import type { DB } from '../db.js';
import type { UserSettings } from './settings.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

export function whatsappConfigured(s: UserSettings) {
  return Boolean(s.integrations.whatsappPhoneNumberId && s.integrations.whatsappToken);
}

export const normalizePhone = (n: string) => n.replace(/[^\d]/g, '').replace(/^00/, '');

export async function sendWhatsapp(s: UserSettings, to: string, text: string) {
  if (!whatsappConfigured(s)) throw new Error('WhatsApp non configurato: Impostazioni → Integrazioni → WhatsApp Business.');
  const r = await fetch(`${GRAPH}/${s.integrations.whatsappPhoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${s.integrations.whatsappToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: normalizePhone(to), type: 'text', text: { body: text } }),
  });
  if (!r.ok) throw new Error(`WhatsApp ha rifiutato il messaggio (${r.status}): ${(await r.text()).slice(0, 200)}`);
}

export interface ChatSummary {
  phone: string;
  name: string | null;
  last_body: string;
  last_direction: string;
  last_at: string;
  unread: number;
  total: number;
}

/** Conversazioni WhatsApp: una per numero, con l'ultimo messaggio e i non letti. */
export function listChats(db: DB, userId: number) {
  return db
    .prepare(
      `SELECT counterpart AS phone,
        MAX(CASE WHEN direction = 'in' THEN subject END) AS name,
        (SELECT body FROM messages m2 WHERE m2.user_id = m.user_id AND m2.channel = 'whatsapp' AND m2.counterpart = m.counterpart ORDER BY id DESC LIMIT 1) AS last_body,
        (SELECT direction FROM messages m2 WHERE m2.user_id = m.user_id AND m2.channel = 'whatsapp' AND m2.counterpart = m.counterpart ORDER BY id DESC LIMIT 1) AS last_direction,
        MAX(created_at) AS last_at,
        SUM(CASE WHEN direction = 'in' AND status = 'received' THEN 1 ELSE 0 END) AS unread,
        COUNT(*) AS total
       FROM messages m WHERE user_id = ? AND channel = 'whatsapp' GROUP BY counterpart ORDER BY last_at DESC`,
    )
    .all(userId) as ChatSummary[];
}

export function chatMessages(db: DB, userId: number, phone: string) {
  const p = normalizePhone(phone);
  db.prepare("UPDATE messages SET status = 'read' WHERE user_id = ? AND channel = 'whatsapp' AND counterpart = ? AND direction = 'in' AND status = 'received'").run(userId, p);
  return db
    .prepare("SELECT id, direction, body, status, created_at FROM messages WHERE user_id = ? AND channel = 'whatsapp' AND counterpart = ? ORDER BY id ASC LIMIT 500")
    .all(userId, p);
}

export async function sendChatMessage(db: DB, userId: number, s: UserSettings, phone: string, text: string) {
  const p = normalizePhone(phone);
  await sendWhatsapp(s, p, text);
  db.prepare("INSERT INTO messages (user_id, channel, direction, counterpart, body) VALUES (?, 'whatsapp', 'out', ?, ?)").run(userId, p, text);
}
