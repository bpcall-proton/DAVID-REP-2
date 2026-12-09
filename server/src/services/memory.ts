import { find, kvGet, kvSet, sqlTime, withDefaults, type DB } from '../store/index.js';
import { config } from '../config.js';
import { CREDIT_COST, consumeCredits } from './billing.js';
import { openaiFor } from './openai.js';
import { getSettings } from './settings.js';

export const MEMORY_KINDS = ['regola', 'preferenza', 'abitudine', 'contatto', 'nota', 'consiglio'] as const;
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

const recent = (db: DB, userId: number, limit: number) => find<MemoryRow>(db, 'memories', { where: { user_id: userId }, order: [['id', 'desc']], limit });

export async function addMemory(db: DB, userId: number, content: string, kind: MemoryKind = 'nota', source = 'conversazione'): Promise<boolean> {
  const rows = await recent(db, userId, 300);
  if (kind === 'regola') {
    // Una correzione sostituisce i ricordi quasi uguali (es. con un «non» in più) invece di essere scartata.
    if (rows.some((m) => norm(m.content) === norm(content))) return false;
    for (const m of rows) if (isDuplicate(content, [m.content])) await db.remove('memories', m.id);
  } else if (isDuplicate(content, rows.map((m) => m.content))) return false;
  await db.insert('memories', withDefaults('memories', { user_id: userId, content, kind, source }));
  return true;
}

interface ChatLog {
  at: string;
  text: string;
}
const chatKey = (userId: number) => `chat-log:${userId}`;
const CHAT_KEEP = 30 * 86400000;

/** Archivia le ultime conversazioni personali, così Sofia può riprendere discorsi e bozze lasciati a metà. */
export async function saveConversation(db: DB, userId: number, transcript: string) {
  const text = transcript.trim();
  if (!text) return;
  const log = (await kvGet<ChatLog[]>(db, chatKey(userId))) ?? [];
  log.push({ at: new Date().toISOString(), text: text.slice(-8000) });
  let size = 0;
  const kept = log.reverse().filter((c) => (size += c.text.length) <= 24000).reverse();
  await kvSet(db, chatKey(userId), kept, CHAT_KEEP);
}

async function recentConversations(db: DB, userId: number, tz: string) {
  const log = (await kvGet<ChatLog[]>(db, chatKey(userId))) ?? [];
  let size = 0;
  const when = new Intl.DateTimeFormat('it-IT', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
  return log
    .reverse()
    .filter((c) => (size += c.text.length) <= 10000)
    .reverse()
    .map((c) => `[${when.format(new Date(c.at))}]\n${c.text}`);
}

/** Ciò che Sofia sa del titolare, da mettere nelle istruzioni della conversazione personale (non nelle telefonate). */
export async function ownerKnowledge(db: DB, userId: number): Promise<string> {
  const s = await getSettings(db, userId);
  const all = await find<MemoryRow>(db, 'memories', { where: { user_id: userId }, order: [['id', 'desc']] });
  const rules = all.filter((m) => m.kind === 'regola').slice(0, 40);
  const rows = all.filter((m) => m.kind !== 'consiglio' && m.kind !== 'regola').slice(0, 60);
  const weekAgo = sqlTime(new Date(Date.now() - 7 * 86400000));
  const tips = s.automations.proactiveTips ? all.filter((m) => m.kind === 'consiglio' && m.created_at >= weekAgo).slice(0, 3) : [];
  const out: string[] = [];
  if (rules.length) out.push('Regole che il titolare ti ha insegnato correggendoti: seguile sempre, hanno la precedenza.', ...rules.map((m) => `- ${m.content}`));
  if (rows.length) out.push('Cosa sai del titolare (preferenze, abitudini, contatti): usalo sempre senza ripeterlo ogni volta.', ...rows.map((m) => `- [${m.kind}] ${m.content}`));
  if (tips.length) out.push('Consigli che hai preparato per il titolare: proponine uno quando è il momento giusto, in una frase.', ...tips.map((m) => `- ${m.content}`));
  const chats = await recentConversations(db, userId, s.profile.timezone);
  if (chats.length)
    out.push(
      'Ultime conversazioni con il titolare, dalla più vecchia alla più recente. Se riprende un discorso, una mail o un messaggio preparato prima («inoltra quel messaggio», «manda la mail di prima»), riprendilo da qui con lo stesso testo e destinatario, senza farti rispiegare. Non riassumerle se non te lo chiede.',
      ...chats,
    );
  return out.join('\n');
}

/**
 * Apprendimento continuo: a fine conversazione personale estrae preferenze, abitudini e usi del titolare
 * e prepara consigli. Non viene mai usato sulle telefonate con i clienti.
 */
export async function learnFromConversation(db: DB, userId: number, transcript: string): Promise<Learned[]> {
  const s = await getSettings(db, userId);
  if (!s.automations.learnHabits || transcript.trim().length < 40) return [];
  if (!(await consumeCredits(db, userId, CREDIT_COST.summary, `Apprendimento ${s.profile.assistantName}`))) return [];
  const known = (await recent(db, userId, 80)).map((m) => m.content);
  const r = await openaiFor(s).chat.completions.create({
    model: config.searchModel,
    response_format: { type: 'json_object' },
    messages: [
      {
        role: 'system',
        content: [
          `Sei ${s.profile.assistantName}, segretaria personale. Analizzi una conversazione con il tuo titolare per conoscerlo meglio.`,
          'Estrai solo fatti stabili e utili in futuro: preferenze (orari, modi di comunicare, gusti), abitudini e routine, usi e costumi, persone importanti e il loro ruolo.',
          'Se il titolare ti ha corretta (orario capito male, dato inventato, modo di fare sbagliato), salva la regola generale per non ripetere l’errore, tipo "regola". Esempio: "Quando il titolare dice «alle 9» per una cena intende le 21".',
          'Non salvare richieste una tantum, dati sensibili (salute, password, dati bancari) né cose già note.',
          s.automations.proactiveTips ? 'Aggiungi al massimo 2 consigli concreti e utili che puoi proporre di tua iniziativa (organizzazione, promemoria, tempi).' : 'Non proporre consigli.',
          'Rispondi solo con JSON: {"memorie":[{"tipo":"regola|preferenza|abitudine|contatto|nota","testo":"..."}],"consigli":[{"testo":"..."}]}. Testi brevi in italiano, in terza persona ("Il titolare...").',
          known.length ? `Già noto:\n${known.map((k) => `- ${k}`).join('\n')}` : '',
        ]
          .filter(Boolean)
          .join('\n'),
      },
      { role: 'user', content: transcript.slice(-12000) },
    ],
  });
  const learned = parseLearned(r.choices[0].message.content ?? '');
  const saved: Learned[] = [];
  for (const l of learned) if (await addMemory(db, userId, l.content, l.kind, 'automatica')) saved.push(l);
  return saved;
}
