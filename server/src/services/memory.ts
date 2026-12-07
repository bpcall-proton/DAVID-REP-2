import type { DB } from '../db.js';
import { config } from '../config.js';
import { CREDIT_COST, consumeCredits } from './billing.js';
import { openaiFor } from './openai.js';
import { getSettings } from './settings.js';

export const MEMORY_KINDS = ['preferenza', 'abitudine', 'contatto', 'nota', 'consiglio'] as const;
export type MemoryKind = (typeof MEMORY_KINDS)[number];

export interface Learned {
  kind: MemoryKind;
  content: string;
}

interface MemoryRow {
  id: number;
  kind: MemoryKind;
  content: string;
  created_at: string;
}

const norm = (t: string) =>
  t
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Somiglianza tra due frasi (parole in comune su parole totali): evita di salvare due volte lo stesso ricordo. */
export function isDuplicate(a: string, known: string[]): boolean {
  const wa = new Set(norm(a).split(' ').filter((w) => w.length > 2));
  if (!wa.size) return true;
  return known.some((k) => {
    const wk = new Set(norm(k).split(' ').filter((w) => w.length > 2));
    const common = [...wa].filter((w) => wk.has(w)).length;
    return norm(a) === norm(k) || common / (wa.size + wk.size - common) >= 0.8;
  });
}

/** Legge la risposta JSON del modello e scarta tutto ciò che non è un ricordo valido. */
export function parseLearned(raw: string): Learned[] {
  let data: any;
  try {
    data = JSON.parse(raw.replace(/^```(json)?|```$/g, '').trim());
  } catch {
    return [];
  }
  const items: any[] = [...(Array.isArray(data?.memorie) ? data.memorie : []), ...(Array.isArray(data?.consigli) ? data.consigli.map((c: any) => ({ tipo: 'consiglio', testo: c?.testo ?? c })) : [])];
  return items
    .map((i) => ({ kind: String(i?.tipo ?? '').toLowerCase() as MemoryKind, content: String(i?.testo ?? '').trim() }))
    .filter((i) => MEMORY_KINDS.includes(i.kind) && i.content.length >= 4 && i.content.length <= 300)
    .slice(0, 8);
}

export function addMemory(db: DB, userId: number, content: string, kind: MemoryKind = 'nota', source = 'conversazione'): boolean {
  const known = (db.prepare('SELECT content FROM memories WHERE user_id = ? ORDER BY id DESC LIMIT 300').all(userId) as Array<{ content: string }>).map((m) => m.content);
  if (isDuplicate(content, known)) return false;
  db.prepare('INSERT INTO memories (user_id, content, kind, source) VALUES (?, ?, ?, ?)').run(userId, content, kind, source);
  return true;
}

/** Ciò che Sofia sa del titolare, da mettere nelle istruzioni della conversazione personale (non nelle telefonate). */
export function ownerKnowledge(db: DB, userId: number): string {
  const s = getSettings(db, userId);
  const rows = db.prepare("SELECT id, kind, content, created_at FROM memories WHERE user_id = ? AND kind != 'consiglio' ORDER BY id DESC LIMIT 60").all(userId) as MemoryRow[];
  const tips = s.automations.proactiveTips
    ? (db.prepare("SELECT id, kind, content, created_at FROM memories WHERE user_id = ? AND kind = 'consiglio' AND created_at >= datetime('now', '-7 days') ORDER BY id DESC LIMIT 3").all(userId) as MemoryRow[])
    : [];
  const out: string[] = [];
  if (rows.length) out.push('Cosa sai del titolare (preferenze, abitudini, contatti): usalo sempre senza ripeterlo ogni volta.', ...rows.map((m) => `- [${m.kind}] ${m.content}`));
  if (tips.length) out.push('Consigli che hai preparato per il titolare: proponine uno quando è il momento giusto, in una frase.', ...tips.map((m) => `- ${m.content}`));
  return out.join('\n');
}

/**
 * Apprendimento continuo: a fine conversazione personale estrae preferenze, abitudini e usi del titolare
 * e prepara consigli. Non viene mai usato sulle telefonate con i clienti.
 */
export async function learnFromConversation(db: DB, userId: number, transcript: string): Promise<Learned[]> {
  const s = getSettings(db, userId);
  if (!s.automations.learnHabits || transcript.trim().length < 40) return [];
  if (!consumeCredits(db, userId, CREDIT_COST.summary, `Apprendimento ${s.profile.assistantName}`)) return [];
  const known = (db.prepare('SELECT content FROM memories WHERE user_id = ? ORDER BY id DESC LIMIT 80').all(userId) as Array<{ content: string }>).map((m) => m.content);
  const r = await openaiFor(s).chat.completions.create({
    model: config.searchModel,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: [
          `Sei ${s.profile.assistantName}, segretaria personale. Analizzi una conversazione con il tuo titolare per conoscerlo meglio.`,
          'Estrai solo fatti stabili e utili in futuro: preferenze (orari, modi di comunicare, gusti), abitudini e routine, usi e costumi, persone importanti e il loro ruolo.',
          'Non salvare richieste una tantum, dati sensibili (salute, password, dati bancari) né cose già note.',
          s.automations.proactiveTips ? 'Aggiungi al massimo 2 consigli concreti e utili che puoi proporre di tua iniziativa (organizzazione, promemoria, tempi).' : 'Non proporre consigli.',
          'Rispondi solo con JSON: {"memorie":[{"tipo":"preferenza|abitudine|contatto|nota","testo":"..."}],"consigli":[{"testo":"..."}]}. Testi brevi in italiano, in terza persona ("Il titolare...").',
          known.length ? `Già noto:\n${known.map((k) => `- ${k}`).join('\n')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      },
      { role: 'user', content: transcript.slice(-12000) },
    ],
  });
  const learned = parseLearned(r.choices[0].message.content ?? '');
  return learned.filter((l) => addMemory(db, userId, l.content, l.kind, 'automatica'));
}
