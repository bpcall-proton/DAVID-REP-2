import { find, withDefaults, type DB } from '../store/index.js';
import { findContact, samePhone, saveContact } from './contacts.js';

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
  location: string | null;
  all_day: number;
  color: string | null;
  /** Canale del promemoria scelto dal cliente; null = impostazioni generali. */
  reminder_channel: 'email' | 'whatsapp' | null;
  google_event_id: string | null;
  updated_at: string | null;
}

export interface AppointmentInput {
  title: string;
  starts_at: string;
  ends_at?: string;
  duration_minutes?: number;
  contact_name?: string;
  contact_email?: string;
  contact_phone?: string;
  notes?: string;
  location?: string;
  all_day?: boolean;
  color?: string;
  reminder_channel?: 'email' | 'whatsapp' | '';
  source?: string;
  /** Salva anche se l'orario si sovrappone ad altri appuntamenti. */
  force?: boolean;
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
  return find<Appointment>(db, 'appointments', {
    where: { user_id: userId },
    range: { field: 'starts_at', lt: to.toISOString() },
    filter: (r) => r.ends_at > from.toISOString(),
    order: [['starts_at', 'asc']],
  });
}

export function overlapping(db: DB, userId: number, start: Date, end: Date, excludeId = 0) {
  return find<Appointment>(db, 'appointments', {
    where: { user_id: userId },
    range: { field: 'starts_at', lt: end.toISOString() },
    filter: (r) => r.id !== excludeId && r.ends_at > start.toISOString(),
  });
}

const endOf = (start: Date, a: { ends_at?: string; duration_minutes?: number }, fallbackMin = 30) => {
  if (a.ends_at) {
    const e = parseInstant(a.ends_at);
    if (e.getTime() <= start.getTime()) throw new Error('La fine deve essere dopo l’inizio');
    return e;
  }
  return new Date(start.getTime() + (a.duration_minutes || fallbackMin) * 60000);
};

export async function createAppointment(db: DB, userId: number, a: AppointmentInput) {
  const start = parseInstant(a.starts_at);
  const end = endOf(start, a);
  const clash = a.force || a.all_day ? [] : (await overlapping(db, userId, start, end)).filter((x) => !x.all_day);
  if (clash.length) return { ok: false as const, error: 'Orario occupato', conflicts: clash };
  const id = await db.insert(
    'appointments',
    withDefaults('appointments', {
      user_id: userId,
      title: a.title,
      starts_at: start.toISOString(),
      ends_at: end.toISOString(),
      contact_name: a.contact_name || null,
      contact_email: a.contact_email || null,
      contact_phone: a.contact_phone || null,
      notes: a.notes || null,
      source: a.source ?? 'assistente',
      location: a.location || null,
      all_day: a.all_day ? 1 : 0,
      color: a.color || null,
      reminder_channel: a.reminder_channel || null,
      updated_at: new Date().toISOString(),
    }),
  );
  const appointment = (await getAppointment(db, userId, id))!;
  await rememberClient(db, userId, appointment);
  return { ok: true as const, appointment };
}

export async function getAppointment(db: DB, userId: number, id: number) {
  const r = (await db.get('appointments', id)) as Appointment | undefined;
  return r && r.user_id === userId ? r : undefined;
}

export async function updateAppointment(db: DB, userId: number, id: number, patch: Partial<AppointmentInput>) {
  const cur = await getAppointment(db, userId, id);
  if (!cur) return { ok: false as const, error: 'Appuntamento non trovato' };
  const start = patch.starts_at ? parseInstant(patch.starts_at) : new Date(cur.starts_at);
  const oldMin = (new Date(cur.ends_at).getTime() - new Date(cur.starts_at).getTime()) / 60000;
  const end = endOf(start, { ends_at: patch.ends_at, duration_minutes: patch.duration_minutes }, oldMin);
  const allDay = patch.all_day ?? Boolean(cur.all_day);
  const clash = patch.force || allDay ? [] : (await overlapping(db, userId, start, end, id)).filter((x) => !x.all_day);
  if (clash.length) return { ok: false as const, error: 'Orario occupato', conflicts: clash };
  const moved = start.toISOString() !== cur.starts_at;
  const pick = <K extends keyof Appointment>(k: K & keyof AppointmentInput) => (patch[k] !== undefined ? (patch[k] as string) || null : cur[k]);
  await db.update('appointments', id, {
    title: patch.title || cur.title,
    notes: pick('notes'),
    starts_at: start.toISOString(),
    ends_at: end.toISOString(),
    location: pick('location'),
    contact_name: pick('contact_name'),
    contact_email: pick('contact_email'),
    contact_phone: pick('contact_phone'),
    all_day: allDay ? 1 : 0,
    color: pick('color'),
    reminder_channel: pick('reminder_channel') as Appointment['reminder_channel'],
    updated_at: new Date().toISOString(),
    ...(moved ? { reminded_24h: 0, reminded_1h: 0 } : {}),
  });
  const appointment = (await getAppointment(db, userId, id))!;
  await rememberClient(db, userId, appointment);
  return { ok: true as const, appointment };
}

export async function cancelAppointment(db: DB, userId: number, id: number) {
  const cur = await getAppointment(db, userId, id);
  if (!cur) return { ok: false, error: 'Appuntamento non trovato' };
  await db.remove('appointments', id);
  return { ok: true, googleEventId: cur.google_event_id };
}

export async function freeSlots(db: DB, userId: number, date: string, durationMin: number, workStart: string, workEnd: string, tz: string, now = new Date()) {
  return freeBetween(db, userId, zonedToUtc(date, workStart, tz), zonedToUtc(date, workEnd, tz), durationMin, now);
}

async function freeBetween(db: DB, userId: number, dayStart: Date, dayEnd: Date, durationMin: number, now: Date) {
  const busy = await listAppointments(db, userId, dayStart, dayEnd);
  const slots: string[] = [];
  const step = 30 * 60000;
  const dur = (durationMin || 30) * 60000;
  for (let t = dayStart.getTime(); t + dur <= dayEnd.getTime(); t += step) {
    if (t < now.getTime()) continue;
    const s = t;
    const e = t + dur;
    if (!busy.some((b) => !b.all_day && new Date(b.starts_at).getTime() < e && new Date(b.ends_at).getTime() > s)) slots.push(new Date(s).toISOString());
  }
  return slots;
}

export const formatLocal = (iso: string, tz: string) =>
  new Intl.DateTimeFormat('it-IT', { timeZone: tz, weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso));

/** Con workStart/workEnd a null (impegni del titolare) l'orario di lavoro non conta: le alternative sono vicine all'ora chiesta. */
export async function checkAvailability(db: DB, userId: number, startsAt: string, durationMin: number, workStart: string | null, workEnd: string | null, tz: string, now = new Date()) {
  const start = parseInstant(startsAt);
  const end = new Date(start.getTime() + (durationMin || 30) * 60000);
  const conflicts = (await overlapping(db, userId, start, end)).filter((x) => !x.all_day);
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(start);
  const hours = workStart !== null && workEnd !== null;
  const outside = hours && (start < zonedToUtc(day, workStart, tz) || end > zonedToUtc(day, workEnd, tz));
  const past = start < now;
  const free = !conflicts.length && !past;
  const alternatives = () =>
    workStart !== null && workEnd !== null
      ? freeSlots(db, userId, day, durationMin, workStart, workEnd, tz, now)
      : freeBetween(db, userId, new Date(start.getTime() - 2 * 3600000), new Date(start.getTime() + 3 * 3600000), durationMin, now);
  return {
    libero: free,
    quando: formatLocal(start.toISOString(), tz),
    nel_passato: past,
    fuori_orario: outside,
    occupato_da: conflicts.map((c) => ({ id: c.id, titolo: c.title, quando: formatLocal(c.starts_at, tz) })),
    alternative: free && !outside ? [] : (await alternatives()).slice(0, 3).map((iso) => ({ starts_at: iso, quando: formatLocal(iso, tz) })),
  };
}

/** Chi prenota con un recapito finisce nella rubrica clienti (senza sovrascrivere quello che c'è già). */
async function rememberClient(db: DB, userId: number, a: Appointment) {
  if (!a.contact_phone && !a.contact_email) return;
  await saveContact(db, userId, { name: a.contact_name, phone: a.contact_phone, email: a.contact_email }, { mode: 'auto', source: 'agenda' }).catch(() => undefined);
}

/** Chi è in rubrica o ha già prenotato con questo numero: per riconoscere chi richiama e chiamarlo per nome. */
export async function knownContact(db: DB, userId: number, phone: string, tz: string) {
  const [card, mine] = await Promise.all([
    findContact(db, userId, { phone }),
    find<Appointment>(db, 'appointments', {
      where: { user_id: userId },
      filter: (r) => Boolean(r.contact_phone && samePhone(r.contact_phone, phone || '')),
      order: [['starts_at', 'desc']],
    }),
  ]);
  const name = card?.name || mine.find((a) => a.contact_name)?.contact_name;
  if (!name) return undefined;
  const upcoming = mine.filter((a) => a.starts_at > new Date().toISOString()).reverse();
  return {
    name,
    email: card?.email ?? mine.find((a) => a.contact_email)?.contact_email ?? null,
    preferences: card?.preferences ?? null,
    notes: card?.notes ?? null,
    upcoming: upcoming.slice(0, 3).map((a) => ({ id: a.id, title: a.title, quando: formatLocal(a.starts_at, tz) })),
  };
}

export async function knownCallerNote(db: DB, userId: number, phone: string, tz: string) {
  const c = await knownContact(db, userId, phone, tz);
  if (!c) return '';
  const next = c.upcoming.length ? ` Ha in agenda: ${c.upcoming.map((u) => `«${u.title}» ${u.quando} (id ${u.id})`).join('; ')}.` : '';
  const card = [c.preferences ? `Preferenze: ${c.preferences}.` : '', c.notes ? `Note del titolare: ${c.notes}.` : ''].filter(Boolean).join(' ');
  return `Numero già noto: è ${c.name}, cliente in rubrica. Salutalo per nome; se dice di essere un’altra persona, credigli. Prima di dare dettagli dei suoi appuntamenti fatti confermare il nome.${next}${card ? ` ${card} Usale per servirlo meglio senza leggergliele.` : ''}`;
}
