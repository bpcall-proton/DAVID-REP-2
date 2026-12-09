import { find, withDefaults, type DB } from '../store/index.js';
import type { UserSettings } from './settings.js';
import { listContacts, samePhone } from './contacts.js';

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

interface MessageRow {
  id: number;
  direction: string;
  counterpart: string;
  subject: string | null;
  body: string;
  status: string;
  created_at: string;
}

/** Conversazioni WhatsApp: una per numero, con l'ultimo messaggio e i non letti. */
export async function listChats(db: DB, userId: number): Promise<ChatSummary[]> {
  const rows = await find<MessageRow>(db, 'messages', { where: { user_id: userId, channel: 'whatsapp' }, order: [['id', 'asc']] });
  const chats = new Map<string, ChatSummary>();
  for (const m of rows) {
    const c = chats.get(m.counterpart) ?? { phone: m.counterpart, name: null, last_body: '', last_direction: '', last_at: '', unread: 0, total: 0 };
    if (m.direction === 'in' && m.subject && (!c.name || m.subject > c.name)) c.name = m.subject;
    c.last_body = m.body;
    c.last_direction = m.direction;
    if (m.created_at > c.last_at) c.last_at = m.created_at;
    if (m.direction === 'in' && m.status === 'received') c.unread++;
    c.total++;
    chats.set(m.counterpart, c);
  }
  const book = (await listContacts(db, userId)).filter((c) => c.name && c.phone);
  for (const c of chats.values()) c.name = book.find((b) => samePhone(b.phone!, c.phone))?.name ?? c.name;
  return [...chats.values()].sort((a, b) => (a.last_at < b.last_at ? 1 : a.last_at > b.last_at ? -1 : 0));
}

export async function chatMessages(db: DB, userId: number, phone: string) {
  const p = normalizePhone(phone);
  const rows = await find<MessageRow>(db, 'messages', { where: { user_id: userId, channel: 'whatsapp', counterpart: p }, order: [['id', 'asc']] });
  for (const m of rows) if (m.direction === 'in' && m.status === 'received') await db.update('messages', m.id, { status: 'read' });
  return rows.slice(0, 500).map(({ id, direction, body, status, created_at }) => ({ id, direction, body, status: direction === 'in' && status === 'received' ? 'read' : status, created_at }));
}

export async function sendChatMessage(db: DB, userId: number, s: UserSettings, phone: string, text: string) {
  const p = normalizePhone(phone);
  await sendWhatsapp(s, p, text);
  await db.insert('messages', withDefaults('messages', { user_id: userId, channel: 'whatsapp', direction: 'out', counterpart: p, body: text }));
}
