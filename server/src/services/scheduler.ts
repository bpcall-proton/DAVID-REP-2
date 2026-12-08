import { tickBackups } from './drive.js';
import { syncAllCalendars } from './google.js';
import { syncAllMailboxes } from './mailbox.js';
import { find, sqlTime, type DB } from '../store/index.js';
import { formatLocal, listAppointments, type Appointment } from './agenda.js';
import { expireSubscriptions } from './billing.js';
import { mailerConfigured, sendMail } from './mailer.js';
import { activeUsers, getSettings } from './settings.js';
import { runTask } from './textAgent.js';
import { sendWhatsapp, whatsappConfigured } from './whatsapp.js';

async function remind(db: DB, a: Appointment, label: string) {
  const s = await getSettings(db, a.user_id);
  const when = formatLocal(a.starts_at, s.profile.timezone);
  const owner = s.profile.ownerName || 'lo studio';
  const text = `Gentile ${a.contact_name ?? 'cliente'}, le ricordiamo l’appuntamento "${a.title}" con ${owner} ${when}. Per spostarlo risponda a questo messaggio o ci chiami.`;
  const email = a.reminder_channel ? a.reminder_channel === 'email' : s.automations.reminderEmail;
  const whatsapp = a.reminder_channel ? a.reminder_channel === 'whatsapp' : s.automations.reminderWhatsapp;
  if (email && a.contact_email && mailerConfigured(s)) await sendMail(s, a.contact_email, `Promemoria appuntamento (${label})`, text);
  if (whatsapp && a.contact_phone && whatsappConfigured(s)) await sendWhatsapp(s, a.contact_phone, text);
}

/** Conferma subito la prenotazione sul canale scelto dal cliente. */
export async function confirmBooking(db: DB, a: Appointment) {
  if (!a.reminder_channel) return undefined;
  const s = await getSettings(db, a.user_id);
  const when = formatLocal(a.starts_at, s.profile.timezone);
  const owner = s.profile.ownerName || 'lo studio';
  const text = `Gentile ${a.contact_name ?? 'cliente'}, confermiamo l’appuntamento "${a.title}" con ${owner} ${when}. Le invieremo un promemoria prima dell’appuntamento. Per spostarlo risponda a questo messaggio o ci chiami.`;
  try {
    if (a.reminder_channel === 'email') {
      if (!a.contact_email) return { inviata: false, errore: 'Manca l’email del cliente' };
      await sendMail(s, a.contact_email, 'Conferma appuntamento', text);
    } else {
      if (!a.contact_phone) return { inviata: false, errore: 'Manca il numero WhatsApp del cliente' };
      await sendWhatsapp(s, a.contact_phone, text);
    }
    return { inviata: true, canale: a.reminder_channel };
  } catch (e) {
    return { inviata: false, errore: (e as Error).message };
  }
}

export async function tickReminders(db: DB, now = new Date()) {
  const active = new Set((await activeUsers(db)).map((u) => u.id));
  const rows = await find<Appointment & { reminded_24h: number; reminded_1h: number }>(db, 'appointments', {
    range: { field: 'starts_at', gt: now.toISOString(), lte: new Date(now.getTime() + 24 * 3600000).toISOString() },
    filter: (a) => active.has(a.user_id) && (!a.reminded_24h || !a.reminded_1h),
  });
  let sent = 0;
  for (const a of rows) {
    const s = await getSettings(db, a.user_id);
    const inMs = new Date(a.starts_at).getTime() - now.getTime();
    const which = inMs <= 3600000 ? '1h' : '24h';
    if (which === '1h' && (a.reminded_1h || !s.automations.reminder1h)) continue;
    if (which === '24h' && (a.reminded_24h || !s.automations.reminder24h)) continue;
    // Con più istanze attive ogni promemoria parte una volta sola
    if (!(await db.claim(`remind:${a.id}:${which}:${a.starts_at}`, 2 * 86400000))) continue;
    try {
      await remind(db, a, which === '1h' ? 'tra 1 ora' : 'domani');
      sent++;
    } catch (e) {
      console.error('[david] promemoria', a.id, (e as Error).message);
    }
    await db.update('appointments', a.id, which === '1h' ? { reminded_1h: 1, reminded_24h: 1 } : { reminded_24h: 1 });
  }
  return sent;
}

async function tickBriefings(db: DB, now = new Date()) {
  for (const u of await activeUsers(db)) {
    const s = await getSettings(db, u.id);
    if (!s.automations.dailyBriefing || !mailerConfigured(s)) continue;
    const tz = s.profile.timezone;
    const hm = new Intl.DateTimeFormat('it-IT', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(now);
    const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(now);
    if (hm < '08:00' || !(await db.claim(`brief:${u.id}:${day}`, 3 * 86400000))) continue;
    const list = await listAppointments(db, u.id, now, new Date(now.getTime() + 16 * 3600000));
    const body = list.length ? list.map((a) => `• ${formatLocal(a.starts_at, tz)} — ${a.title}${a.contact_name ? ` (${a.contact_name})` : ''}`).join('\n') : 'Nessun appuntamento oggi.';
    await sendMail(s, u.email, `Buongiorno! La tua giornata con ${s.profile.assistantName}`, body).catch(() => undefined);
  }
}

async function tickTasks(db: DB) {
  const queued = await find<{ id: number; user_id: number; kind: string; prompt: string }>(db, 'tasks', { where: { status: 'queued' }, order: [['id', 'asc']] });
  const task = queued[0];
  if (!task || !(await db.claim(`task:${task.id}`))) return;
  await db.update('tasks', task.id, { status: 'running' });
  try {
    const result = await runTask(db, task);
    await db.update('tasks', task.id, { status: 'done', result, finished_at: sqlTime() });
  } catch (e) {
    await db.update('tasks', task.id, { status: 'error', result: (e as Error).message, finished_at: sqlTime() });
  }
}

/** Un giro di tutti i lavori programmati (usato dal cron su Vercel, dove i processi non restano sempre accesi). */
export async function runScheduledOnce(db: DB) {
  const jobs = [tickReminders(db), tickBriefings(db), expireSubscriptions(db), tickTasks(db), syncAllCalendars(db), syncAllMailboxes(db), tickBackups(db)];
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
