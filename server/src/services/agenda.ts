import type { DB } from '../db.js';

export interface Appointment {
  id: number;
  user_id: number;
  title: string;
  starts_at: string;
  ends_at: string;
  contact_name: string | null;
  contact_email: string | null;
  contact_phone: string | null;
  notes: string | null;
  source: string;
}

export function tzOffsetMs(tz: string, date: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(date)
      .map((p) => [p.type, p.value]),
  );
  const asUtc = Date.UTC(+parts.year, +parts.month - 1, +parts.day, +parts.hour, +parts.minute, +parts.second);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** Converte data e ora locali (nel fuso indicato) in un istante UTC. */
export function zonedToUtc(date: string, time: string, tz: string) {
  const [y, m, d] = date.split('-').map(Number);
  const [h, mi] = time.split(':').map(Number);
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const first = guess - tzOffsetMs(tz, new Date(guess));
  return new Date(guess - tzOffsetMs(tz, new Date(first)));
}

export function parseInstant(value: string) {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`Data non valida: ${value}`);
  return d;
}

export function listAppointments(db: DB, userId: number, from: Date, to: Date) {
  return db
    .prepare('SELECT * FROM appointments WHERE user_id = ? AND ends_at > ? AND starts_at < ? ORDER BY starts_at')
    .all(userId, from.toISOString(), to.toISOString()) as Appointment[];
}

export function overlapping(db: DB, userId: number, start: Date, end: Date, excludeId = 0) {
  return db
    .prepare('SELECT * FROM appointments WHERE user_id = ? AND id != ? AND starts_at < ? AND ends_at > ?')
    .all(userId, excludeId, end.toISOString(), start.toISOString()) as Appointment[];
}

export function createAppointment(
  db: DB,
  userId: number,
  a: { title: string; starts_at: string; duration_minutes?: number; contact_name?: string; contact_email?: string; contact_phone?: string; notes?: string; source?: string },
) {
  const start = parseInstant(a.starts_at);
  const end = new Date(start.getTime() + (a.duration_minutes || 30) * 60000);
  const clash = overlapping(db, userId, start, end);
  if (clash.length) return { ok: false as const, error: 'Orario occupato', conflicts: clash };
  const r = db
    .prepare(
      'INSERT INTO appointments (user_id, title, starts_at, ends_at, contact_name, contact_email, contact_phone, notes, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .run(userId, a.title, start.toISOString(), end.toISOString(), a.contact_name ?? null, a.contact_email ?? null, a.contact_phone ?? null, a.notes ?? null, a.source ?? 'assistente');
  return { ok: true as const, appointment: db.prepare('SELECT * FROM appointments WHERE id = ?').get(r.lastInsertRowid) as Appointment };
}

export function updateAppointment(
  db: DB,
  userId: number,
  id: number,
  patch: { starts_at?: string; duration_minutes?: number; title?: string; notes?: string },
) {
  const cur = db.prepare('SELECT * FROM appointments WHERE id = ? AND user_id = ?').get(id, userId) as Appointment | undefined;
  if (!cur) return { ok: false as const, error: 'Appuntamento non trovato' };
  const start = patch.starts_at ? parseInstant(patch.starts_at) : new Date(cur.starts_at);
  const duration = patch.duration_minutes ?? (new Date(cur.ends_at).getTime() - new Date(cur.starts_at).getTime()) / 60000;
  const end = new Date(start.getTime() + duration * 60000);
  const clash = overlapping(db, userId, start, end, id);
  if (clash.length) return { ok: false as const, error: 'Orario occupato', conflicts: clash };
  const moved = start.toISOString() !== cur.starts_at;
  db.prepare(
    `UPDATE appointments SET title = ?, notes = ?, starts_at = ?, ends_at = ?${moved ? ', reminded_24h = 0, reminded_1h = 0' : ''} WHERE id = ?`,
  ).run(patch.title ?? cur.title, patch.notes ?? cur.notes, start.toISOString(), end.toISOString(), id);
  return { ok: true as const, appointment: db.prepare('SELECT * FROM appointments WHERE id = ?').get(id) as Appointment };
}

export function cancelAppointment(db: DB, userId: number, id: number) {
  const r = db.prepare('DELETE FROM appointments WHERE id = ? AND user_id = ?').run(id, userId);
  return r.changes ? { ok: true } : { ok: false, error: 'Appuntamento non trovato' };
}

export function freeSlots(db: DB, userId: number, date: string, durationMin: number, workStart: string, workEnd: string, tz: string, now = new Date()) {
  const dayStart = zonedToUtc(date, workStart, tz);
  const dayEnd = zonedToUtc(date, workEnd, tz);
  const busy = listAppointments(db, userId, dayStart, dayEnd);
  const slots: string[] = [];
  const step = 30 * 60000;
  const dur = (durationMin || 30) * 60000;
  for (let t = dayStart.getTime(); t + dur <= dayEnd.getTime(); t += step) {
    if (t < now.getTime()) continue;
    const s = t;
    const e = t + dur;
    if (!busy.some((b) => new Date(b.starts_at).getTime() < e && new Date(b.ends_at).getTime() > s)) slots.push(new Date(s).toISOString());
  }
  return slots;
}

export const formatLocal = (iso: string, tz: string) =>
  new Intl.DateTimeFormat('it-IT', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));
