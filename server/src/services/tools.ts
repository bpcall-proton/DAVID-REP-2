import type { DB } from '../db.js';
import { config } from '../config.js';
import { cancelAppointment, createAppointment, formatLocal, freeSlots, listAppointments, updateAppointment } from './agenda.js';
import { CREDIT_COST, consumeCredits } from './billing.js';
import { sendAndStore } from './mailbox.js';
import { getSettings } from './settings.js';
import { normalizePhone, sendWhatsapp } from './whatsapp.js';
import { openaiFor } from './openai.js';
import { afterChange, afterDelete } from './google.js';
import { startOutboundCall } from './phone.js';
import type { Channel } from './assistant.js';
import { MEMORY_KINDS, addMemory } from './memory.js';

type Args = Record<string, any>;

export async function webSearch(db: DB, userId: number, query: string) {
  const s = getSettings(db, userId);
  const client = openaiFor(s);
  const r = await client.responses.create({
    model: config.searchModel,
    tools: [{ type: 'web_search' }],
    input: `Cerca su internet e rispondi in italiano in modo sintetico (max 120 parole), citando le fonti principali con il nome del sito. Domanda: ${query}`,
  });
  return r.output_text;
}

export async function runTool(db: DB, userId: number, name: string, args: Args, channel: Channel): Promise<unknown> {
  const s = getSettings(db, userId);
  const tz = s.profile.timezone;
  const cost = name === 'web_search' ? CREDIT_COST.web_search : name === 'delegate_task' ? CREDIT_COST.task : CREDIT_COST.tool;
  if (!['open_panel', 'end_call', 'transfer_call'].includes(name) && !consumeCredits(db, userId, cost, `Strumento ${name}`)) {
    return { error: 'Crediti AI esauriti: ricarica dalla Pagina Servizio.' };
  }
  const withLocal = <T extends { starts_at: string }>(a: T) => ({ ...a, quando: formatLocal(a.starts_at, tz) });
  switch (name) {
    case 'list_appointments': {
      const from = args.from ? new Date(args.from) : new Date();
      const to = args.to ? new Date(args.to) : new Date(from.getTime() + 7 * 86400000);
      return listAppointments(db, userId, from, to).map(withLocal);
    }
    case 'find_free_slots':
      return freeSlots(db, userId, args.date, args.duration_minutes ?? 30, s.profile.workStart, s.profile.workEnd, tz)
        .slice(0, 8)
        .map((iso) => ({ starts_at: iso, quando: formatLocal(iso, tz) }));
    case 'create_appointment': {
      const r = createAppointment(db, userId, { ...args, source: channel } as any);
      if (r.ok) afterChange(db, userId, r.appointment.id);
      return r.ok ? { ok: true, appuntamento: withLocal(r.appointment) } : { ...r, conflicts: r.conflicts.map(withLocal) };
    }
    case 'update_appointment': {
      const { force: _f, ...patch } = args;
      const r = updateAppointment(db, userId, Number(args.id), patch);
      if (r.ok) afterChange(db, userId, r.appointment.id);
      return r;
    }
    case 'cancel_appointment': {
      const { googleEventId, ...r } = cancelAppointment(db, userId, Number(args.id));
      if (r.ok) afterDelete(db, userId, googleEventId);
      return r;
    }
    case 'send_email': {
      try {
        return await sendAndStore(db, userId, { to: args.to, subject: args.subject, body: args.body });
      } catch (e) {
        return { error: (e as Error).message };
      }
    }
    case 'send_whatsapp': {
      try {
        await sendWhatsapp(s, args.to, args.text);
        db.prepare("INSERT INTO messages (user_id, channel, direction, counterpart, body) VALUES (?, 'whatsapp', 'out', ?, ?)").run(userId, normalizePhone(args.to), args.text);
        return { ok: true };
      } catch (e) {
        return { error: (e as Error).message };
      }
    }
    case 'list_messages': {
      const rows = args.channel
        ? db.prepare('SELECT * FROM messages WHERE user_id = ? AND channel = ? ORDER BY id DESC LIMIT 15').all(userId, args.channel)
        : db.prepare('SELECT * FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT 15').all(userId);
      return rows;
    }
    case 'web_search':
      try {
        return { risultato: await webSearch(db, userId, String(args.query)) };
      } catch (e) {
        return { error: (e as Error).message };
      }
    case 'remember':
      if (channel !== 'web') return { error: 'La memoria del titolare si aggiorna solo nelle conversazioni con lui.' };
      return { ok: true, nuovo: addMemory(db, userId, String(args.content), MEMORY_KINDS.includes(args.kind) ? args.kind : 'nota') };
    case 'recall': {
      const words = String(args.query ?? '')
        .toLowerCase()
        .split(/\s+/)
        .filter((w) => w.length > 2);
      const all = db.prepare('SELECT id, content, created_at FROM memories WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(userId) as Array<{ content: string }>;
      return all.filter((m) => !words.length || words.some((w) => m.content.toLowerCase().includes(w))).slice(0, 10);
    }
    case 'delegate_task': {
      if (s.engine.mode !== 'pro') return { error: 'Modalità Pro non attiva.' };
      const r = db.prepare('INSERT INTO tasks (user_id, kind, prompt) VALUES (?, ?, ?)').run(userId, String(args.kind ?? 'analisi'), String(args.prompt));
      return { ok: true, task_id: r.lastInsertRowid, nota: 'Compito in lavorazione: il risultato arriverà nel pannello Compiti.' };
    }
    case 'call_contact':
      try {
        return await startOutboundCall(db, userId, String(args.phone), String(args.goal));
      } catch (e) {
        return { error: (e as Error).message };
      }
    case 'open_panel':
      return { ok: true };
    default:
      return { error: `Strumento sconosciuto: ${name}` };
  }
}
