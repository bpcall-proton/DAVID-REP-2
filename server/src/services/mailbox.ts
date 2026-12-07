import { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject } from 'mailparser';
import type { DB } from '../db.js';
import { sendMail } from './mailer.js';
import { getSettings, saveSettings, type UserSettings } from './settings.js';

export type Folder = 'inbox' | 'sent';

export interface EmailRow {
  id: number;
  folder: Folder;
  uid: number | null;
  message_id: string;
  in_reply_to: string | null;
  from_name: string | null;
  from_addr: string | null;
  to_addr: string | null;
  cc: string | null;
  subject: string | null;
  date: string;
  snippet: string | null;
  body_text: string | null;
  body_html: string | null;
  attachments: string | null;
  seen: number;
}

/** Ricezione: usa i dati IMAP, altrimenti riprova con utente/password SMTP sullo stesso dominio. */
export function imapConfig(s: UserSettings) {
  const i = s.integrations;
  const host = i.imapHost || (i.smtpHost ? i.smtpHost.replace(/^smtp\./, 'imap.') : '');
  const user = i.imapUser || i.smtpUser;
  const pass = i.imapPass || i.smtpPass;
  if (!host || !user || !pass) return null;
  return { host, port: i.imapPort || 993, user, pass };
}

const addr = (a?: AddressObject | AddressObject[]) =>
  (Array.isArray(a) ? a : a ? [a] : [])
    .flatMap((x) => x.value)
    .map((v) => v.address)
    .filter(Boolean)
    .join(', ');

async function client(s: UserSettings) {
  const c = imapConfig(s);
  if (!c) throw new Error('Casella non configurata: Impostazioni → Email (IMAP).');
  const imap = new ImapFlow({ host: c.host, port: c.port, secure: c.port === 993, auth: { user: c.user, pass: c.pass }, logger: false });
  await imap.connect();
  return imap;
}

/** Scarica gli ultimi messaggi di Posta in arrivo e Inviata e li salva nel database. */
export async function syncMailbox(db: DB, userId: number, limit = 60) {
  const s = getSettings(db, userId);
  const imap = await client(s);
  const upsert = db.prepare(
    `INSERT INTO emails (user_id, folder, uid, message_id, in_reply_to, from_name, from_addr, to_addr, cc, subject, date, snippet, body_text, body_html, attachments, seen)
     VALUES (@user_id, @folder, @uid, @message_id, @in_reply_to, @from_name, @from_addr, @to_addr, @cc, @subject, @date, @snippet, @body_text, @body_html, @attachments, @seen)
     ON CONFLICT (user_id, folder, message_id) DO UPDATE SET uid = excluded.uid, seen = excluded.seen`,
  );
  let count = 0;
  try {
    const boxes = await imap.list();
    const sent = boxes.find((b) => b.specialUse === '\\Sent')?.path;
    const targets: Array<[Folder, string]> = [['inbox', 'INBOX'], ...(sent ? ([['sent', sent]] as Array<[Folder, string]>) : [])];
    for (const [folder, path] of targets) {
      const lock = await imap.getMailboxLock(path);
      try {
        const total = imap.mailbox ? imap.mailbox.exists : 0;
        if (!total) continue;
        const range = `${Math.max(1, total - limit + 1)}:*`;
        for await (const m of imap.fetch(range, { uid: true, flags: true, envelope: true, source: true })) {
          if (!m.source) continue;
          const p = await simpleParser(m.source);
          const text = (p.text ?? '').slice(0, 100000);
          const from = p.from?.value[0];
          upsert.run({
            user_id: userId,
            folder,
            uid: m.uid,
            message_id: p.messageId || `uid:${path}:${m.uid}`,
            in_reply_to: p.inReplyTo ?? null,
            from_name: from?.name || null,
            from_addr: from?.address || null,
            to_addr: addr(p.to) || null,
            cc: addr(p.cc) || null,
            subject: p.subject ?? null,
            date: new Date(p.date ?? m.envelope?.date ?? Date.now()).toISOString(),
            snippet: text.replace(/\s+/g, ' ').trim().slice(0, 180),
            body_text: text,
            body_html: typeof p.html === 'string' ? p.html.slice(0, 300000) : null,
            attachments: p.attachments.length ? JSON.stringify(p.attachments.map((a) => ({ name: a.filename ?? 'allegato', size: a.size }))) : null,
            seen: m.flags?.has('\\Seen') ? 1 : 0,
          });
          count++;
        }
      } finally {
        lock.release();
      }
    }
  } finally {
    await imap.logout().catch(() => undefined);
  }
  const lastSync = new Date().toISOString();
  saveSettings(db, userId, { integrations: { mailLastSync: lastSync } });
  return { count, lastSync };
}

export function listEmails(db: DB, userId: number, folder: Folder, q = '', limit = 100) {
  const like = `%${q}%`;
  return db
    .prepare(
      `SELECT id, folder, from_name, from_addr, to_addr, subject, date, snippet, seen, attachments IS NOT NULL AS has_attachments FROM emails
       WHERE user_id = ? AND folder = ? AND (? = '' OR subject LIKE ? OR from_addr LIKE ? OR from_name LIKE ? OR to_addr LIKE ? OR snippet LIKE ?)
       ORDER BY date DESC LIMIT ?`,
    )
    .all(userId, folder, q, like, like, like, like, like, limit);
}

export function getEmail(db: DB, userId: number, id: number) {
  return db.prepare('SELECT * FROM emails WHERE id = ? AND user_id = ?').get(id, userId) as EmailRow | undefined;
}

/** Segna come letta in David e, se possibile, anche sul server di posta. */
export async function markSeen(db: DB, userId: number, e: EmailRow) {
  if (e.seen) return;
  db.prepare('UPDATE emails SET seen = 1 WHERE id = ?').run(e.id);
  if (e.folder !== 'inbox' || !e.uid) return;
  const imap = await client(getSettings(db, userId));
  try {
    const lock = await imap.getMailboxLock('INBOX');
    try {
      await imap.messageFlagsAdd(String(e.uid), ['\\Seen'], { uid: true });
    } finally {
      lock.release();
    }
  } finally {
    await imap.logout().catch(() => undefined);
  }
}

export async function sendAndStore(db: DB, userId: number, m: { to: string; cc?: string; subject: string; body: string; replyTo?: number }) {
  const s = getSettings(db, userId);
  const orig = m.replyTo ? getEmail(db, userId, m.replyTo) : undefined;
  const info = await sendMail(s, m.to, m.subject, m.body, {
    cc: m.cc || undefined,
    inReplyTo: orig?.message_id,
    references: orig?.message_id,
  });
  db.prepare(
    `INSERT OR IGNORE INTO emails (user_id, folder, message_id, in_reply_to, from_addr, to_addr, cc, subject, date, snippet, body_text, seen)
     VALUES (?, 'sent', ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
  ).run(userId, info.messageId || `local:${Date.now()}`, orig?.message_id ?? null, info.from, m.to, m.cc || null, m.subject, new Date().toISOString(), m.body.slice(0, 180), m.body);
  db.prepare("INSERT INTO messages (user_id, channel, direction, counterpart, subject, body) VALUES (?, 'email', 'out', ?, ?, ?)").run(userId, m.to, m.subject, m.body);
  return { ok: true };
}

export async function syncAllMailboxes(db: DB) {
  const rows = db.prepare("SELECT id FROM users WHERE status = 'active'").all() as Array<{ id: number }>;
  for (const r of rows) {
    if (!imapConfig(getSettings(db, r.id))) continue;
    await syncMailbox(db, r.id).catch(() => undefined);
  }
}
