import { randomUUID } from 'node:crypto';
import WebSocket from 'ws';
import { kvDelete, kvGet, kvSet, sqlTime, withDefaults, type DB } from '../store/index.js';
import { config } from '../config.js';
import { buildInstructions, realtimeAudioInput, toolsFor } from './assistant.js';
import { addUsage, canUseVoice, consumeMinutes, emptyUsage, getSubscription, usageFromResponse } from './billing.js';
import { sendMail } from './mailer.js';
import { openaiFor, openaiKeyFor, voiceFor } from './openai.js';
import { activeUsers, allUserSettings, getSettings, type UserSettings } from './settings.js';
import { knownCallerNote } from './agenda.js';
import { runTool } from './tools.js';
import { saveContact } from './contacts.js';
import { normalizePhone } from './whatsapp.js';
import { summarize } from './textAgent.js';

interface SipHeader {
  name: string;
  value: string;
}

/** Chiamate in uscita in attesa che Twilio colleghi il SIP: condivise tra le istanze del server. */
type PendingOutbound = { userId: number; phone: string; goal: string };
const OUTBOUND_TTL = 600000;

const header = (h: SipHeader[], name: string) => h.find((x) => x.name.toLowerCase() === name.toLowerCase())?.value ?? '';
export const sipNumber = (v: string) => normalizePhone((/sip:([^@;>]+)/.exec(v)?.[1] ?? v).replace(/^tel:/, ''));

export async function findUserByNumber(db: DB, dialed: string) {
  const n = normalizePhone(dialed);
  if (!n) return undefined;
  for (const { userId, settings } of await allUserSettings(db)) {
    const own = normalizePhone(settings.integrations.sipNumber || settings.integrations.twilioFromNumber);
    if (own && (own.endsWith(n) || n.endsWith(own))) return userId;
  }
  for (const u of await activeUsers(db)) {
    const own = normalizePhone(u.phone_number ?? '');
    if (own && (own.endsWith(n) || n.endsWith(own))) return u.id;
  }
  return undefined;
}

/** Le chiamate SIP arrivano nel progetto OpenAI della piattaforma (trunk e webhook): vanno gestite con la sua chiave, non con quella del cliente. */
const sipKey = (s?: UserSettings) => config.openaiKey || openaiKeyFor(s);
const sipClient = (s?: UserSettings) => openaiFor(config.openaiKey ? undefined : s);

/** Gestisce l'evento webhook OpenAI `realtime.call.incoming` (chiamata SIP in arrivo dal centralino). */
export async function handleIncomingCall(db: DB, data: { call_id: string; sip_headers: SipHeader[] }) {
  const headers = data.sip_headers ?? [];
  const outToken = header(headers, 'X-David-Out');
  const outbound = outToken ? await kvGet<PendingOutbound>(db, `outbound:${outToken}`) : undefined;
  if (outbound) await kvDelete(db, `outbound:${outToken}`);
  const from = sipNumber(header(headers, 'From'));
  const to = sipNumber(header(headers, 'To'));
  const userId = outbound?.userId ?? (await findUserByNumber(db, to));
  const client = sipClient(userId ? await getSettings(db, userId) : undefined);
  if (!userId || !(await canUseVoice(db, userId))) {
    await client.realtime.calls.reject(data.call_id, { status_code: 486 });
    return { accepted: false };
  }
  const s = await getSettings(db, userId);
  const extra = outbound
    ? `Questa è una chiamata IN USCITA che fai tu verso ${outbound.phone} per conto del titolare. Obiettivo: ${outbound.goal}. Presentati come assistente virtuale e vai dritto all’obiettivo.`
    : `Il chiamante ha il numero ${from || 'sconosciuto'}. ${from ? await knownCallerNote(db, userId, from, s.profile.timezone) : ''}`;
  await client.realtime.calls.accept(data.call_id, {
    type: 'realtime',
    model: config.realtimeModel,
    instructions: buildInstructions('telefono', s, extra),
    audio: {
      input: realtimeAudioInput(s, 'telefono'),
      output: { voice: voiceFor(s) as any },
    },
    tools: toolsFor('telefono', s) as any,
  });
  const rowId = await db.insert(
    'calls',
    withDefaults('calls', { user_id: userId, call_id: data.call_id, direction: outbound ? 'out' : 'in', caller: outbound ? to : from, callee: outbound ? outbound.phone : to }),
  );
  const other = outbound ? outbound.phone : from;
  if (other) await saveContact(db, userId, { phone: other }, { mode: 'auto', source: 'telefono', touch: true }).catch(() => undefined);
  await attachSideband(db, userId, data.call_id, rowId, other || undefined);
  return { accepted: true, userId };
}

async function attachSideband(db: DB, userId: number, callId: string, rowId: number, counterpart?: string) {
  const s = await getSettings(db, userId);
  const apiKey = sipKey(s);
  const client = sipClient(s);
  const started = Date.now();
  const transcript: string[] = [];
  let usage = emptyUsage();
  const ws = new WebSocket(`wss://api.openai.com/v1/realtime?call_id=${encodeURIComponent(callId)}`, {
    headers: { Authorization: `Bearer ${apiKey}` },
  });
  const send = (o: unknown) => ws.readyState === WebSocket.OPEN && ws.send(JSON.stringify(o));
  const minutesLeft = (await getSubscription(db, userId)).minutes_left;
  const limit = setTimeout(() => client.realtime.calls.hangup(callId).catch(() => undefined), Math.max(30, minutesLeft * 60) * 1000);

  ws.on('open', () => send({ type: 'response.create' }));
  ws.on('message', async (raw) => {
    let ev: any;
    try {
      ev = JSON.parse(raw.toString());
    } catch {
      return;
    }
    if (ev.type === 'response.done' && ev.response?.usage) usage = addUsage(usage, usageFromResponse(ev.response.usage));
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
      output = await runTool(db, userId, ev.name, args, 'telefono', counterpart).catch((e) => ({ error: String(e) }));
    }
    send({ type: 'conversation.item.create', item: { type: 'function_call_output', call_id: ev.call_id, output: JSON.stringify(output) } });
    send({ type: 'response.create' });
  });
  ws.on('close', async () => {
    clearTimeout(limit);
    const seconds = Math.round((Date.now() - started) / 1000);
    await consumeMinutes(db, userId, seconds, 'telefono', usage);
    const text = transcript.join('\n');
    const summary = text ? await summarize(db, userId, text).catch(() => '') : '';
    await db.update('calls', rowId, { ended_at: sqlTime(), seconds, transcript: text, summary });
    const call = (await db.get('calls', rowId)) as { caller: string; direction: string };
    await db.insert(
      'messages',
      withDefaults('messages', {
        user_id: userId,
        channel: 'telefono',
        direction: call.direction,
        counterpart: call.caller || 'sconosciuto',
        subject: 'Telefonata',
        body: summary || text || 'Chiamata senza conversazione',
      }),
    );
    const owner = (await db.get('users', userId)) as { email: string };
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
  const s = await getSettings(db, userId);
  const { twilioAccountSid: sid, twilioAuthToken: token, twilioFromNumber: from } = s.integrations;
  const project = process.env.OPENAI_PROJECT_ID;
  if (!sid || !token || !from) throw new Error('Chiamate in uscita non configurate: Impostazioni → Centralino (Twilio).');
  if (!project) throw new Error('OPENAI_PROJECT_ID mancante sul server.');
  if (!(await canUseVoice(db, userId))) throw new Error('Minuti esauriti: rinnova dalla Pagina Servizio.');
  const tokenId = randomUUID();
  await kvSet(db, `outbound:${tokenId}`, { userId, phone, goal } satisfies PendingOutbound, OUTBOUND_TTL);
  const twiml = `<Response><Dial><Sip>sip:${project}@sip.api.openai.com;transport=tls?X-David-Out=${tokenId}</Sip></Dial></Response>`;
  const r = await fetch(`https://api.twilio.com/2010-04-01/Accounts/${sid}/Calls.json`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${sid}:${token}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ To: phone, From: from, Twiml: twiml }),
  });
  if (!r.ok) throw new Error(`Twilio ha rifiutato la chiamata (${r.status}): ${(await r.text()).slice(0, 200)}`);
  return { ok: true, nota: 'Chiamata avviata: riceverai il riassunto a fine telefonata.' };
}
