import type { DB } from '../db.js';
import { googleAvailable, tokenRequest } from './google.js';
import { getSettings, saveSettings, type UserSettings } from './settings.js';

const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const FOLDER = 'David - Backup';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
/** Backup conservati sul Drive del cliente: i più vecchi vengono cancellati. */
export const KEEP_BACKUPS = 14;
const DAY = 86400000;

/** Dati personali del cliente salvati nel backup (la posta si risincronizza da IMAP, gli account restano sul server). */
const TABLES = ['appointments', 'memories', 'calls', 'messages', 'tasks'] as const;

export interface BackupFile {
  id: string;
  name: string;
  createdTime: string;
  size?: string;
}

export interface Backup {
  app: 'David';
  version: 1;
  exportedAt: string;
  settings: Partial<Pick<UserSettings, 'profile' | 'engine' | 'automations'>>;
  tables: Record<string, Array<Record<string, unknown>>>;
}

export const driveConnected = (s: UserSettings) => Boolean(s.integrations.driveRefreshToken);

export function exportUserData(db: DB, userId: number, now = new Date()): Backup {
  const s = getSettings(db, userId);
  const { customLlmApiKey: _key, ...engine } = s.engine;
  const tables: Backup['tables'] = {};
  for (const t of TABLES) {
    tables[t] = (db.prepare(`SELECT * FROM ${t} WHERE user_id = ? ORDER BY id`).all(userId) as Array<Record<string, unknown>>).map(
      ({ id: _id, user_id: _u, ...row }) => row,
    );
  }
  return { app: 'David', version: 1, exportedAt: now.toISOString(), settings: { profile: s.profile, engine: engine as UserSettings['engine'], automations: s.automations }, tables };
}

/** Sostituisce i dati personali del cliente con quelli del backup. */
export function importUserData(db: DB, userId: number, data: Backup) {
  if (data?.app !== 'David' || typeof data.tables !== 'object') throw new Error('Il file non è un backup di David.');
  const counts: Record<string, number> = {};
  db.transaction(() => {
    for (const t of TABLES) {
      const rows = Array.isArray(data.tables[t]) ? data.tables[t] : [];
      const cols = (db.prepare(`PRAGMA table_info(${t})`).all() as Array<{ name: string }>).map((c) => c.name).filter((c) => c !== 'id' && c !== 'user_id');
      db.prepare(`DELETE FROM ${t} WHERE user_id = ?`).run(userId);
      counts[t] = 0;
      for (const row of rows) {
        const use = cols.filter((c) => c in row);
        const r = db
          .prepare(`INSERT OR IGNORE INTO ${t} (user_id${use.map((c) => `, ${c}`).join('')}) VALUES (?${use.map(() => ', ?').join('')})`)
          .run(userId, ...use.map((c) => row[c] as never));
        counts[t] += r.changes;
      }
    }
    if (data.settings) saveSettings(db, userId, data.settings);
  })();
  return counts;
}

const tokens = new Map<number, { token: string; exp: number }>();
async function accessToken(userId: number, s: UserSettings) {
  const c = tokens.get(userId);
  if (c && c.exp > Date.now() + 60000) return c.token;
  const t = await tokenRequest({ refresh_token: s.integrations.driveRefreshToken, grant_type: 'refresh_token' });
  tokens.set(userId, { token: t.access_token!, exp: Date.now() + 3300 * 1000 });
  return t.access_token!;
}

async function drive(userId: number, s: UserSettings, url: string, init: RequestInit = {}) {
  const r = await fetch(url, { ...init, headers: { Authorization: `Bearer ${await accessToken(userId, s)}`, ...(init.headers ?? {}) } });
  if (!r.ok && r.status !== 404) throw new Error(`Google Drive (${r.status}): ${(await r.text()).slice(0, 200)}`);
  return r;
}

function ready(db: DB, userId: number) {
  const s = getSettings(db, userId);
  if (!googleAvailable()) throw new Error('Google Drive non è attivo sulla piattaforma (manca GOOGLE_CLIENT_ID).');
  if (!driveConnected(s)) throw new Error('Collega prima il tuo Google Drive.');
  return s;
}

/** Cartella «David - Backup» nel Drive del cliente: la ricrea se è stata cancellata. */
async function folderId(db: DB, userId: number, s: UserSettings) {
  const known = s.integrations.driveFolderId;
  if (known) {
    const r = await drive(userId, s, `${API}/${encodeURIComponent(known)}?fields=id,trashed`);
    if (r.ok && !((await r.json()) as { trashed?: boolean }).trashed) return known;
  }
  const r = await drive(userId, s, `${API}?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: FOLDER, mimeType: FOLDER_MIME }),
  });
  const { id } = (await r.json()) as { id: string };
  saveSettings(db, userId, { integrations: { driveFolderId: id } });
  return id;
}

async function listIn(userId: number, s: UserSettings, folder: string) {
  const q = new URLSearchParams({
    q: `'${folder}' in parents and trashed = false`,
    orderBy: 'createdTime desc',
    fields: 'files(id,name,createdTime,size)',
    pageSize: '100',
  });
  const r = await drive(userId, s, `${API}?${q}`);
  return r.ok ? (((await r.json()) as { files?: BackupFile[] }).files ?? []) : [];
}

export async function listBackups(db: DB, userId: number) {
  const s = ready(db, userId);
  return s.integrations.driveFolderId ? listIn(userId, s, s.integrations.driveFolderId) : [];
}

export async function backupNow(db: DB, userId: number, now = new Date()) {
  const s = ready(db, userId);
  const folder = await folderId(db, userId, s);
  const name = `david-backup-${now.toISOString().slice(0, 16).replace(':', '-')}.json`;
  const boundary = `david${now.getTime()}`;
  const body =
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify({ name, parents: [folder], mimeType: 'application/json' })}\r\n` +
    `--${boundary}\r\nContent-Type: application/json\r\n\r\n${JSON.stringify(exportUserData(db, userId, now))}\r\n--${boundary}--`;
  const r = await drive(userId, s, `${UPLOAD}?uploadType=multipart&fields=id,name,createdTime,size`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  });
  if (!r.ok) throw new Error('Cartella di backup non trovata su Google Drive, riprova.');
  const file = (await r.json()) as BackupFile;
  for (const old of (await listIn(userId, s, folder)).slice(KEEP_BACKUPS)) await drive(userId, s, `${API}/${encodeURIComponent(old.id)}`, { method: 'DELETE' });
  saveSettings(db, userId, { integrations: { driveLastBackup: now.toISOString() } });
  return file;
}

export async function restoreBackup(db: DB, userId: number, fileId: string) {
  const s = ready(db, userId);
  const r = await drive(userId, s, `${API}/${encodeURIComponent(fileId)}?alt=media`);
  if (!r.ok) throw new Error('Backup non trovato su Google Drive.');
  return importUserData(db, userId, (await r.json()) as Backup);
}

export function disconnectDrive(db: DB, userId: number) {
  tokens.delete(userId);
  saveSettings(db, userId, { integrations: { driveRefreshToken: '', driveEmail: '', driveFolderId: '', driveLastBackup: '' } });
}

/** Backup automatico una volta al giorno per chi ha collegato Drive. */
export async function tickBackups(db: DB, now = new Date()) {
  if (!googleAvailable()) return;
  const rows = db.prepare("SELECT id FROM users WHERE status = 'active'").all() as Array<{ id: number }>;
  for (const { id } of rows) {
    const s = getSettings(db, id);
    if (!driveConnected(s) || !s.automations.driveAutoBackup) continue;
    const last = Date.parse(s.integrations.driveLastBackup || '') || 0;
    if (now.getTime() - last < DAY) continue;
    await backupNow(db, id, now).catch((e) => console.error('[david] backup Drive', id, (e as Error).message));
  }
}
