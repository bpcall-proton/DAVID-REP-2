import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import type { DB } from '../db.js';
import { config } from '../config.js';
import { buildInstructions, toolsFor } from './assistant.js';
import { canUseVoice, consumeMinutes, getSubscription } from './billing.js';
import { sendMail } from './mailer.js';
import { openaiFor, voiceFor } from './openai.js';
import { allUserSettings, getSettings } from './settings.js';
import { runTool } from './tools.js';
import { normalizePhone } from './whatsapp.js';
import { summarize } from './textAgent.js';

interface SipHeader {
  name: string;
  value: string;
}

const pendingOutbound = new Map<string, { userId: number; phone: string; goal: string; at: number }>();

const header = (h: SipHeader[], name: string) => h.find((x) => x.name.toLowerCase() === name.toLowerCase())?.value ?? '';
export const sipNumber = (v: string) => normalizePhone((/sip:([^@;>]+)/.exec(v)?.[1] ?? v).replace(/^tel:/, ''));

export function findUserByNumber(db: DB, dialed: string) {
  const n = normalizePhone(dialed);
  if (!n) return undefined;
  const byUser = db.prepare("SELECT id FROM users WHERE status = 'active' AND phone_number IS NOT NULL").all() as Array<{ id: number }>;
  for (const { userId, settings } of allUserSettings(db)) {
    const own = normalizePhone(settings.integrations.sipNumber || settings.integrations.twilioFromNumber);
    if (own && (own.endsWith(n) || n.endsWith(own))) return userId;
  }
  for (const u of byUser) {
    const row = db.prepare('SELECT phone_number FROM users WHERE id = ?').get(u.id) as { phone_number: string };
    const own = normalizePhone(row.phone_number);
    if (own && (own.endsWith(n) || n.endsWith(own))) return u.id;
  }
  return undefined;
}

/** Gestisce l'evento webhook OpenAI `realtime.call.incoming` (chiamata SIP in arrivo dal centralino). */
export async function handleIncomingCall(db: DB, data: { call_id: string; sip_headers: SipHeader[] }) {
  const headers = data.sip_headers ?? [];
  const outToken = header(headers, 'X-David-Out');
  const outbound = outToken ? pendingOutbound.get(outToken) : undefined;
  if (outbound) pendingOutbound.delete(outToken);
  const from = sipNumber(header(headers, 'From'));
  const to = sipNumber(header(headers, 'To'));
  const userId = outbound?.userId ?? findUserByNumber(db, to);
  const client = openaiFor(userId ? getSettings(db, userId) : undefined);
  if (!userId || !canUseVoice(db, userId)) {
    await client.realtime.calls.reject(data.call_id, { status_code: 486 });
    return { accepted: false };
  }
  const s = getSettings(db, userId);
  const extra = outbound
    ? `Questa è una chiamata IN USCITA che fai tu verso ${outbound.phone} per conto del titolare. Obiettivo: ${outbound.goal}. Presentati come assistente virtuale e vai dritto all’obiettivo.`
    : `Il chiamante ha il numero ${from || 'sconosciuto'}.`;
  await client.realtime.calls.accept(data.call_id, {
    type: 'realtime',
    model: config.realtimeModel,
    instructions: buildInstructions('telefono', s, extra),
    audio: {
      input: { transcription: { model: 'gpt-4o-mini-transcribe' }, turn_detection: { type: 'semantic_vad' } },
      output: { voice: voiceFor(s) as any },
    },
    tools: toolsFor('telefono', s) as any,
  });
  const callRow = db
    .prepare('INSERT INTO calls (user_id, call_id, direction, caller, callee) VALUES (?, ?, ?, ?, ?)')
    .run(userId, data.call_id, outbound ? 'out' : 'in', outbound ? to : from, outbound ? outbound.phone : to);
  attachSideband(db, userId, data.call_id, Number(callRow.lastInsertRowid));
  return { accepted: true, userId };
}

function attachSideband(db: DB, userId: number, callId: string, rowId: number) {
  const s = getSettings(db, userId);
  const apiKey = s.integrations.openaiApiKey || config.openaiKey;
  const client = openaiFor(s);
  const started = Date.now();
  const transcript: string[] = [];
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(callId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const send = (o: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));
  const minutesLeft = getSubscription(db, userId).minutes_left;
  const limit = setTimeout(() => client.realtime.calls.hangup(callId).catch(() => undefined), Math.max(30, minutesLeft * 60) * 1000);

  ws.on('open', () => send({ type: 'response.create' }));
  ws.on('message', async (raw) => {
    let ev: any;
    try {
      ev = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (ev.type === 'conversation.item.input_audio_transcription.completed' && ev.transcript) transcript.push(`Chiamante: ${ev.transcript}`);
    if ((ev.type === 'response.output_audio_transcript.done' || ev.type === 'response.audio_transcript.done') && ev.transcript)
      transcript.push(`Assistente: ${ev.transcript}`);
    if (ev.type !== 'response.function_call_arguments.done') return;
    let args: Record<string, unknown> = {};
    try {
      args = JSON.parse(ev.arguments || '{}');
    } catch {
      /* argomenti non validi */
    }
    let output: unknown;
    if (ev.name === 'transfer_call') {
      const target = s.profile.ownerPhone;
      if (!target) output = { error: 'Numero del titolare non impostato: prendi un messaggio.' };
      else {
        await client.realtime.calls.refer(callId, { target_uri: `tel:${target}` }).catch((e) => (output = { error: String(e) }));
        output ??= { ok: true };
      }
    } else if (ev.name === 'end_call') {
      setTimeout(() => client.realtime.calls.hangup(callId).catch(() => undefined), 2500);
      output = { ok: true };
    } else {
      output = await runTool(db, userId, ev.name, args, 'telefono').catch((e) => ({ error: String(e) }));
    }
    send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: JSON.stringify(output) } });
    send({ type: 'response.create' });
  });
  ws.on('close', async () => {
    clearTimeout(limit);
    const seconds = Math.round((Date.now() - started) / 1000);
    consumeMinutes(db, userId, seconds, 'telefono');
    const text = transcript.join('\n');
    const summary = text ? await summarize(db, userId, text).catch(() => '') : '';
    db.prepare("UPDATE calls SET ended_at = datetime('now'), seconds = ?, transcript = ?, summary = ? WHERE id = ?").run(seconds, text, summary, rowId);
    const call = db.prepare('SELECT * FROM calls WHERE id = ?').get(rowId) as { caller: string; direction: string };
    db.prepare("INSERT INTO messages (user_id, channel, direction, counterpart, subject, body) VALUES (?, 'telefono', ?, ?, 'Telefonata', ?)").run(
      userId,
      call.direction,
      call.caller || 'sconosciuto',
      summary || text || 'Chiamata senza conversazione',
    );
    const owner = db.prepare('SELECT email FROM users WHERE id = ?').get(userId) as { email: string };
    if (s.automations.callSummaryEmail && summary) {
      await sendMail(s, owner.email, `Telefonata ${call.direction === 'in' ? 'da' : 'a'} ${call.caller || 'numero sconosciuto'}`, `${summary}\n\n---\n${text}`).catch(
        () => undefined,
      );
    }
  });
  ws.on('error', (e) => console.error('[david] sideband', callId, e.message));
}

/** Telefonata in uscita: Twilio chiama il contatto e collega l'audio al SIP di OpenAI. */
export async function startOutboundCall(db: DB, userId: number, phone: string, goal: string) {
  const s = getSettings(db, userId);
  const { twilioAccountSid: sid, twilioAuthToken: token, twilioFromNumber: from } = s.integrations;
  const project = process.env.OPENAI_PROJECT_ID;
  if (!sid || !token || !from) throw new Error('Chiamate in uscita non configurate: Impostazioni → Centralino (Twilio).');
  if (!project) throw new Error('OPENAI_PROJECT_ID mancante sul server.');
  if (!canUseVoice(db, userId)) throw new Error('Minuti esauriti: rinnova dalla Pagina Servizio.');
  const tokenId = randomUUID();
  pendingOutbound.set(tokenId, { userId, phone, goal, at: Date.now() });
  for (const [k, v] of pendingOutbound) if (Date.now() - v.at > 600000) pendingOutbound.delete(k);
  const twiml = `<Response><Dial><Sip>sip:${project}@sip.api.openai.com;transport=tls?X-David-Out=${tokenId}</Sip></Dial></Response>`;
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: phone, From: from, Twiml: twiml }),
  });
  if (!r.ok) throw new Error(`Twilio ha rifiutato la chiamata (${r.status}): ${(await r.text()).slice(0, 200)}`);
  return { ok: true, nota: 'Chiamata avviata: riceverai il riassunto a fine telefonata.' };
}
