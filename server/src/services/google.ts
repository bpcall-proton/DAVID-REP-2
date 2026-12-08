import { SignJWT, jwtVerify } from 'jose';
import { find, updateWhere, withDefaults, type DB } from '../store/index.js';
import { config } from '../config.js';
import { getAppointment, zonedToUtc, type Appointment } from './agenda.js';
import { activeUsers, getSettings, saveSettings, type UserSettings } from './settings.js';

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN = 'https://oauth2.googleapis.com/token';
const CAL = 'https://www.googleapis.com/calendar/v3';
export type GooglePurpose = 'calendar' | 'drive';
const SCOPES: Record<GooglePurpose, string[]> = {
  calendar: ['openid', 'email', 'https://www.googleapis.com/auth/calendar.events'],
  // drive.file: solo i file creati da David, non il resto del Drive del cliente
  drive: ['openid', 'email', 'https://www.googleapis.com/auth/drive.file'],
};
const STATE: Record<GooglePurpose, string> = { calendar: 'google', drive: 'drive' };
/** Finestra sincronizzata: 60 giorni indietro, 1 anno avanti. */
const PAST_DAYS = 60;
const FUTURE_DAYS = 365;

export const googleAvailable = () => Boolean(config.google.clientId && config.google.clientSecret);
export const googleConnected = (s: UserSettings) => Boolean(s.integrations.googleRefreshToken);
const redirectUri = () => `${config.publicUrl.replace(/\/$/, '')}/api/webhooks/google-callback`;
const secret = () => new TextEncoder().encode(config.appSecret);

export async function authUrl(userId: number, purpose: GooglePurpose = 'calendar') {
  const state = await new SignJWT({ p: STATE[purpose] }).setProtectedHeader({ alg: 'HS256' }).setSubject(String(userId)).setExpirationTime('15m').sign(secret());
  const q = new URLSearchParams({
    client_id: config.google.clientId,
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: SCOPES[purpose].join(' '),
    access_type: 'offline',
    prompt: 'consent',
    state,
  });
  return `${AUTH}?${q}`;
}

export async function tokenRequest(body: Record<string, string>) {
  const r = await fetch(TOKEN, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: config.google.clientId, client_secret: config.google.clientSecret, ...body }),
  });
  const j = (await r.json()) as { access_token?: string; refresh_token?: string; id_token?: string; error?: string; error_description?: string };
  if (!r.ok || !j.access_token) throw new Error(`Google ha rifiutato l'accesso: ${j.error_description || j.error || r.status}`);
  return j;
}

/** Completa l'OAuth: salva il refresh token cifrato nelle impostazioni dell'utente. */
export async function handleCallback(db: DB, code: string, state: string): Promise<{ userId: number; purpose: GooglePurpose }> {
  const { payload } = await jwtVerify(state, secret());
  const purpose = (Object.keys(STATE) as GooglePurpose[]).find((k) => STATE[k] === payload.p);
  if (!purpose) throw new Error('Stato OAuth non valido');
  const userId = Number(payload.sub);
  const t = await tokenRequest({ code, grant_type: 'authorization_code', redirect_uri: redirectUri() });
  const email = t.id_token ? (JSON.parse(Buffer.from(t.id_token.split('.')[1], 'base64url').toString()).email as string) : '';
  if (purpose === 'drive') {
    const prevDrive = (await getSettings(db, userId)).integrations.driveRefreshToken;
    await saveSettings(db, userId, { integrations: { driveRefreshToken: t.refresh_token || prevDrive, driveEmail: email, driveFolderId: '' } });
    return { userId, purpose };
  }
  const prev = (await getSettings(db, userId)).integrations.googleRefreshToken;
  await saveSettings(db, userId, {
    integrations: { googleRefreshToken: t.refresh_token || prev, googleEmail: email, googleCalendarId: 'primary', googleLastSync: '' },
  });
  await syncCalendar(db, userId).catch(() => undefined);
  return { userId, purpose };
}

export async function disconnectGoogle(db: DB, userId: number) {
  await saveSettings(db, userId, { integrations: { googleRefreshToken: '', googleEmail: '', googleLastSync: '' } });
  await updateWhere(db, 'appointments', { where: { user_id: userId }, filter: (a) => Boolean(a.google_event_id) }, { google_event_id: null });
}

const tokens = new Map<number, { token: string; exp: number }>();
async function accessToken(userId: number, s: UserSettings) {
  const c = tokens.get(userId);
  if (c && c.exp > Date.now() + 60000) return c.token;
  const t = await tokenRequest({ refresh_token: s.integrations.googleRefreshToken, grant_type: 'refresh_token' });
  tokens.set(userId, { token: t.access_token!, exp: Date.now() + 3300 * 1000 });
  return t.access_token!;
}

async function gcal<T>(userId: number, s: UserSettings, path: string, init: RequestInit = {}): Promise<T> {
  const token = await accessToken(userId, s);
  const r = await fetch(`${CAL}${path}`, {
    ...init,
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
  });
  if (r.status === 204 || r.status === 410) return {} as T;
  if (!r.ok) throw new Error(`Google Calendar (${r.status}): ${(await r.text()).slice(0, 200)}`);
  return (await r.json()) as T;
}

interface GEvent {
  id: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  colorId?: string;
  updated?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
}

const calPath = (s: UserSettings) => `/calendars/${encodeURIComponent(s.integrations.googleCalendarId || 'primary')}/events`;

function toGoogle(a: Appointment, tz: string) {
  const day = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: tz }).format(new Date(iso));
  const when = a.all_day
    ? { start: { date: day(a.starts_at) }, end: { date: day(a.ends_at) === day(a.starts_at) ? day(new Date(new Date(a.starts_at).getTime() + 86400000).toISOString()) : day(a.ends_at) } }
    : { start: { dateTime: a.starts_at, timeZone: tz }, end: { dateTime: a.ends_at, timeZone: tz } };
  const extra = [a.contact_name, a.contact_phone, a.contact_email].filter(Boolean).join(' · ');
  return {
    summary: a.title,
    description: [a.notes, extra && `Contatto: ${extra}`].filter(Boolean).join('\n\n') || undefined,
    location: a.location || undefined,
    ...when,
  };
}

/** Invia a Google un appuntamento creato o modificato in David. */
export async function pushAppointment(db: DB, userId: number, id: number) {
  const s = await getSettings(db, userId);
  if (!googleAvailable() || !googleConnected(s)) return;
  const a = await getAppointment(db, userId, id);
  if (!a) return;
  const body = JSON.stringify(toGoogle(a, s.profile.timezone));
  if (a.google_event_id) {
    await gcal(userId, s, `${calPath(s)}/${encodeURIComponent(a.google_event_id)}`, { method: 'PATCH', body });
  } else {
    const ev = await gcal<GEvent>(userId, s, calPath(s), { method: 'POST', body });
    await db.update('appointments', id, { google_event_id: ev.id });
  }
}

export async function deleteRemote(db: DB, userId: number, googleEventId: string | null | undefined) {
  const s = await getSettings(db, userId);
  if (!googleEventId || !googleAvailable() || !googleConnected(s)) return;
  await gcal(userId, s, `${calPath(s)}/${encodeURIComponent(googleEventId)}`, { method: 'DELETE' });
}

/** Gli errori di rete vengono ignorati e recuperati alla prossima sincronizzazione. */
export const afterChange = (db: DB, userId: number, id: number) => pushAppointment(db, userId, id).catch(() => undefined);
export const afterDelete = (db: DB, userId: number, googleEventId?: string | null) => deleteRemote(db, userId, googleEventId).catch(() => undefined);

/**
 * Sincronizzazione bidirezionale:
 * - gli eventi Google entrano o aggiornano l'agenda di David;
 * - gli eventi cancellati su Google spariscono anche da David;
 * - gli appuntamenti nati in David e non ancora su Google vengono inviati.
 */
export async function syncCalendar(db: DB, userId: number, now = new Date()) {
  const s = await getSettings(db, userId);
  if (!googleAvailable()) throw new Error('Google Calendar non è attivo sulla piattaforma (manca GOOGLE_CLIENT_ID).');
  if (!googleConnected(s)) throw new Error('Collega prima il tuo Google Calendar.');
  const tz = s.profile.timezone;
  const timeMin = new Date(now.getTime() - PAST_DAYS * 86400000);
  const timeMax = new Date(now.getTime() + FUTURE_DAYS * 86400000);
  const events: GEvent[] = [];
  let pageToken = '';
  do {
    const q = new URLSearchParams({
      timeMin: timeMin.toISOString(),
      timeMax: timeMax.toISOString(),
      singleEvents: 'true',
      showDeleted: 'true',
      maxResults: '2500',
      ...(pageToken ? { pageToken } : {}),
    });
    const r = await gcal<{ items?: GEvent[]; nextPageToken?: string }>(userId, s, `${calPath(s)}?${q}`);
    events.push(...(r.items ?? []));
    pageToken = r.nextPageToken ?? '';
  } while (pageToken);

  const instant = (t: { dateTime?: string; date?: string } | undefined) =>
    t?.dateTime ? new Date(t.dateTime).toISOString() : t?.date ? zonedToUtc(t.date, '00:00', tz).toISOString() : null;
  const mine = await find<Appointment>(db, 'appointments', { where: { user_id: userId } });
  const byEvent = new Map(mine.filter((x) => x.google_event_id).map((x) => [x.google_event_id!, x]));
  const seen = new Set<string>();
  let imported = 0;
  let removed = 0;
  for (const e of events) {
    const row = byEvent.get(e.id);
    if (e.status === 'cancelled') {
      if (row) {
        await db.remove('appointments', row.id);
        byEvent.delete(e.id);
        removed++;
      }
      continue;
    }
    const start = instant(e.start);
    const end = instant(e.end);
    if (!start || !end) continue;
    seen.add(e.id);
    const vals = {
      title: e.summary || '(senza titolo)',
      starts_at: start,
      ends_at: end,
      notes: e.description ?? null,
      location: e.location ?? null,
      all_day: e.start?.date ? 1 : 0,
      color: e.colorId ?? null,
      updated_at: e.updated ?? now.toISOString(),
    };
    if (row) await db.update('appointments', row.id, row.starts_at === start ? vals : { ...vals, reminded_24h: 0, reminded_1h: 0 });
    else {
      const id = await db.insert('appointments', withDefaults('appointments', { user_id: userId, ...vals, source: 'google', google_event_id: e.id }));
      byEvent.set(e.id, { ...vals, id, user_id: userId, google_event_id: e.id } as Appointment);
      imported++;
    }
  }
  // Eventi collegati a Google ma non più presenti nella finestra: cancellati su Google
  for (const l of mine)
    if (l.google_event_id && byEvent.has(l.google_event_id) && l.starts_at >= timeMin.toISOString() && l.starts_at < timeMax.toISOString() && !seen.has(l.google_event_id)) {
      await db.remove('appointments', l.id);
      removed++;
    }

  const local = mine.filter((x) => !x.google_event_id && x.ends_at > timeMin.toISOString());
  let exported = 0;
  for (const l of local) {
    await pushAppointment(db, userId, l.id);
    exported++;
  }
  await saveSettings(db, userId, { integrations: { googleLastSync: now.toISOString() } });
  return { imported, updated: events.length - imported, removed, exported, lastSync: now.toISOString() };
}

export async function syncAllCalendars(db: DB) {
  if (!googleAvailable()) return;
  for (const r of await activeUsers(db)) {
    if (!googleConnected(await getSettings(db, r.id))) continue;
    await syncCalendar(db, r.id).catch(() => undefined);
  }
}
