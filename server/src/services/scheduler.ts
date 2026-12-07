import { tickBackups } from './drive.js';
import { syncAllCalendars } from './google.js';
import { syncAllMailboxes } from './mailbox.js';
import type { DB } from '../db.js';
import { formatLocal, listAppointments, type Appointment } from './agenda.js';
import { expireSubscriptions } from './billing.js';
import { mailerConfigured, sendMail } from './mailer.js';
import { getSettings } from './settings.js';
import { runTask } from './textAgent.js';
import { sendWhatsapp, whatsappConfigured } from './whatsapp.js';

const briefed = new Set<string>();

async function remind(db: DB, a: Appointment, label: string) {
  const s = getSettings(db, a.user_id);
  const when = formatLocal(a.starts_at, s.profile.timezone);
  const owner = s.profile.ownerName || 'lo studio';
  const text = `Gentile ${a.contact_name ?? 'cliente'}, le ricordiamo l’appuntamento "${a.title}" con ${owner} ${when}. Per spostarlo risponda a questo messaggio o ci chiami.`;
  if (s.automations.reminderEmail && a.contact_email && mailerConfigured(s)) await sendMail(s, a.contact_email, `Promemoria appuntamento (${label})`, text);
  if (s.automations.reminderWhatsapp && a.contact_phone && whatsappConfigured(s)) await sendWhatsapp(s, a.contact_phone, text);
}

export async function tickReminders(db: DB, now = new Date()) {
  const rows = db
    .prepare(
      "SELECT a.* FROM appointments a JOIN users u ON u.id = a.user_id WHERE u.status = 'active' AND a.starts_at > ? AND a.starts_at <= ? AND (a.reminded_24h = 0 OR a.reminded_1h = 0)",
    )
    .all(now.toISOString(), new Date(now.getTime() + 24 * 3600000).toISOString()) as Array<Appointment & { reminded_24h: number; reminded_1h: number }>;
  let sent = 0;
  for (const a of rows) {
    const s = getSettings(db, a.user_id);
    const inMs = new Date(a.starts_at).getTime() - now.getTime();
    const which = inMs <= 3600000 ? '1h' : '24h';
    if (which === '1h' && (a.reminded_1h || !s.automations.reminder1h)) continue;
    if (which === '24h' && (a.reminded_24h || !s.automations.reminder24h)) continue;
    try {
      await remind(db, a, which === '1h' ? 'tra 1 ora' : 'domani');
      sent++;
    } catch (e) {
      console.error('[david] promemoria', a.id, (e as Error).message);
    }
    db.prepare(`UPDATE appointments SET reminded_${which} = 1${which === '1h' ? ', reminded_24h = 1' : ''} WHERE id = ?`).run(a.id);
  }
  return sent;
}

async function tickBriefings(db: DB, now = new Date()) {
  const users = db.prepare("SELECT id, email FROM users WHERE status = 'active'").all() as Array<{ id: number; email: string }>;
  for (const u of users) {
    const s = getSettings(db, u.id);
    if (!s.automations.dailyBriefing || !mailerConfigured(s)) continue;
    const tz = s.profile.timezone;
    const hm = new Intl.DateTimeFormat('it-IT', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(now);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
    if (hm < '08:00' || briefed.has(`${u.id}:${day}`)) continue;
    briefed.add(`${u.id}:${day}`);
    const list = listAppointments(db, u.id, now, new Date(now.getTime() + 16 * 3600000));
    const body = list.length ? list.map((a) => `• ${formatLocal(a.starts_at, tz)} — ${a.title}${a.contact_name ? ` (${a.contact_name})` : ''}`).join('\n') : 'Nessun appuntamento oggi.';
    await sendMail(s, u.email, `Buongiorno! La tua giornata con ${s.profile.assistantName}`, body).catch(() => undefined);
  }
}

async function tickTasks(db: DB) {
  const task = db.prepare("SELECT * FROM tasks WHERE status = 'queued' ORDER BY id LIMIT 1").get() as
    | { id: number; user_id: number; kind: string; prompt: string }
    | undefined;
  if (!task) return;
  db.prepare("UPDATE tasks SET status = 'running' WHERE id = ?").run(task.id);
  try {
    const result = await runTask(db, task);
    db.prepare("UPDATE tasks SET status = 'done', result = ?, finished_at = datetime('now') WHERE id = ?").run(result, task.id);
  } catch (e) {
    db.prepare("UPDATE tasks SET status = 'error', result = ?, finished_at = datetime('now') WHERE id = ?").run((e as Error).message, task.id);
  }
}

/** Un giro di tutti i lavori programmati (usato dal cron su Vercel, dove i processi non restano sempre accesi). */
export async function runScheduledOnce(db: DB) {
  const jobs = [tickReminders(db), tickBriefings(db), Promise.resolve(expireSubscriptions(db)), tickTasks(db), syncAllCalendars(db), syncAllMailboxes(db), tickBackups(db)];
  const results = await Promise.allSettled(jobs);
  return { ok: true, errori: results.filter((r) => r.status === 'rejected').length };
}

export function startScheduler(db: DB) {
  const safe = (f: () => Promise<unknown>) => () => f().catch((e) => console.error('[david] scheduler', e));
  setInterval(safe(() => tickReminders(db)), 60000);
  setInterval(safe(() => tickBriefings(db)), 60000);
  setInterval(safe(async () => expireSubscriptions(db)), 300000);
  setInterval(safe(() => tickTasks(db)), 4000);
  setInterval(safe(() => syncAllCalendars(db)), 5 * 60000);
  setInterval(safe(() => syncAllMailboxes(db)), 5 * 60000);
  setInterval(safe(() => tickBackups(db)), 60 * 60000);
}
