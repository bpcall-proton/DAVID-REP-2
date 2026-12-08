import { ImapFlow } from 'imapflow';
import { simpleParser, type AddressObject } from 'mailparser';
import { find, withDefaults, type DB } from '../store/index.js';
import { sendMail } from './mailer.js';
import { activeUsers, getSettings, saveSettings, type UserSettings } from './settings.js';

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
  const s = await getSettings(db, userId);
  const imap = await client(s);
  const existing = new Map((await find<EmailRow>(db, 'emails', { where: { user_id: userId } })).map((e) => [`${e.folder}\n${e.message_id}`, e]));
  const upsert = async (row: Omit<EmailRow, 'id'> & { user_id: number }) => {
    const cur = existing.get(`${row.folder}\n${row.message_id}`);
    if (cur) {
      if (cur.uid !== row.uid || cur.seen !== row.seen) await db.update('emails', cur.id, { uid: row.uid, seen: row.seen });
    } else {
      const id = await db.insert('emails', withDefaults('emails', row));
      existing.set(`${row.folder}\n${row.message_id}`, { ...row, id });
    }
  };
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
          await upsert({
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
  await saveSettings(db, userId, { integrations: { mailLastSync: lastSync } });
  return { count, lastSync };
}

export async function listEmails(db: DB, userId: number, folder: Folder, q = '', limit = 100) {
  const needle = q.toLowerCase();
  const rows = await find<EmailRow>(db, 'emails', {
    where: { user_id: userId, folder },
    filter: (e) => !needle || [e.subject, e.from_addr, e.from_name, e.to_addr, e.snippet].some((v) => v?.toLowerCase().includes(needle)),
    order: [['date', 'desc']],
    limit,
  });
  return rows.map(({ id, folder, from_name, from_addr, to_addr, subject, date, snippet, seen, attachments }) => ({
    id,
    folder,
    from_name,
    from_addr,
    to_addr,
    subject,
    date,
    snippet,
    seen,
    has_attachments: attachments ? 1 : 0,
  }));
}

export async function getEmail(db: DB, userId: number, id: number) {
  const e = (await db.get('emails', id)) as (EmailRow & { user_id: number }) | undefined;
  return e && e.user_id === userId ? e : undefined;
}

/** Segna come letta in David e, se possibile, anche sul server di posta. */
export async function markSeen(db: DB, userId: number, e: EmailRow) {
  if (e.seen) return;
  await db.update('emails', e.id, { seen: 1 });
  if (e.folder !== 'inbox' || !e.uid) return;
  const imap = await client(await getSettings(db, userId));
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
  const s = await getSettings(db, userId);
  const orig = m.replyTo ? await getEmail(db, userId, m.replyTo) : undefined;
  const info = await sendMail(s, m.to, m.subject, m.body, {
    cc: m.cc || undefined,
    inReplyTo: orig?.message_id,
    references: orig?.message_id,
  });
  const messageId = info.messageId || `local:${Date.now()}`;
  if (!(await find(db, 'emails', { where: { user_id: userId, folder: 'sent', message_id: messageId } })).length)
    await db.insert(
      'emails',
      withDefaults('emails', {
        user_id: userId,
        folder: 'sent',
        message_id: messageId,
        in_reply_to: orig?.message_id ?? null,
        from_addr: info.from,
        to_addr: m.to,
        cc: m.cc || null,
        subject: m.subject,
        date: new Date().toISOString(),
        snippet: m.body.slice(0, 180),
        body_text: m.body,
        seen: 1,
      }),
    );
  await db.insert('messages', withDefaults('messages', { user_id: userId, channel: 'email', direction: 'out', counterpart: m.to, subject: m.subject, body: m.body }));
  return { ok: true };
}

export async function syncAllMailboxes(db: DB) {
  for (const r of await activeUsers(db)) {
    if (!imapConfig(await getSettings(db, r.id))) continue;
    await syncMailbox(db, r.id).catch(() => undefined);
  }
}
