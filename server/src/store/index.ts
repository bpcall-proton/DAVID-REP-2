import bcrypt from 'bcryptjs';
import { config } from '../config.js';

export type Row = Record<string, any>;
export type Table =
  | 'plans'
  | 'users'
  | 'subscriptions'
  | 'transactions'
  | 'settings'
  | 'appointments'
  | 'messages'
  | 'emails'
  | 'calls'
  | 'contacts'
  | 'memories'
  | 'tasks'
  | 'audit'
  | 'kv';

/** Filtro su un solo campo per intervalli (es. appuntamenti tra due date). */
export interface Range {
  field: string;
  gt?: string | number;
  gte?: string | number;
  lt?: string | number;
  lte?: string | number;
}

export interface Query {
  /** Uguaglianze (null = campo vuoto). */
  where?: Row;
  range?: Range;
  filter?: (r: Row) => boolean;
  order?: Array<[string, 'asc' | 'desc']>;
  limit?: number;
}

/**
 * Archivio dei dati di David. Due implementazioni con lo stesso comportamento:
 * SQLite (sviluppo, app desktop, test) e Firestore (produzione su Vercel, dati persistenti).
 */
export interface Store {
  readonly kind: 'sqlite' | 'firestore';
  /** Inserisce una riga con id numerico progressivo e restituisce l'id. */
  insert(t: Table, row: Row): Promise<number>;
  /** Crea o aggiorna (unione dei campi) la riga con la chiave indicata. */
  put(t: Table, key: string | number, row: Row): Promise<void>;
  get(t: Table, key: string | number): Promise<Row | undefined>;
  /** Uguaglianze e intervallo vengono eseguiti dal database, filtro/ordinamento/limite in memoria. */
  query(t: Table, q: Pick<Query, 'where' | 'range'>): Promise<Row[]>;
  update(t: Table, key: string | number, patch: Row): Promise<void>;
  remove(t: Table, key: string | number): Promise<void>;
  removeWhere(t: Table, where: Row): Promise<number>;
  /** Somma i valori ai campi numerici in modo atomico, senza scendere sotto `min`. */
  adjust(t: Table, key: string | number, deltas: Record<string, number>, min?: number): Promise<void>;
  /** Prenota una chiave una sola volta (idempotenza tra più istanze): true solo al primo tentativo. */
  claim(key: string, ttlMs?: number): Promise<boolean>;
  close?(): Promise<void>;
}

export type DB = Store;

export const KEY: Partial<Record<Table, string>> = { plans: 'id', subscriptions: 'user_id', settings: 'user_id', kv: 'key' };
export const keyOf = (t: Table) => KEY[t] ?? 'id';

/** Data e ora UTC nel formato usato da SQLite (datetime('now')). */
export const sqlTime = (d = new Date()) => d.toISOString().replace('T', ' ').slice(0, 19);

/** Valori predefiniti delle colonne (in Firestore non esistono default di schema). */
export const DEFAULTS: Partial<Record<Table, () => Row>> = {
  plans: () => ({ period_days: 30, active: 1, description: '' }),
  users: () => ({ role: 'user', status: 'active', phone_number: null, firebase_uid: null, created_at: sqlTime(), last_login_at: null }),
  subscriptions: () => ({ plan_id: null, minutes_left: 0, credits_left: 0, renews_at: null, auto_renew: 1, status: 'none' }),
  transactions: () => ({ amount_cents: 0, minutes: 0, credits: 0, provider_cost_cents: 0, measured: 0, external_id: null, created_at: sqlTime() }),
  settings: () => ({ data: '{}' }),
  appointments: () => ({
    contact_name: null,
    contact_email: null,
    contact_phone: null,
    notes: null,
    source: 'assistente',
    reminded_24h: 0,
    reminded_1h: 0,
    location: null,
    all_day: 0,
    color: null,
    reminder_channel: null,
    google_event_id: null,
    updated_at: null,
    created_at: sqlTime(),
  }),
  messages: () => ({ subject: null, status: 'sent', created_at: sqlTime() }),
  emails: () => ({ uid: null, in_reply_to: null, from_name: null, from_addr: null, to_addr: null, cc: null, subject: null, snippet: null, body_text: null, body_html: null, attachments: null, seen: 0, created_at: sqlTime() }),
  calls: () => ({ caller: null, callee: null, started_at: sqlTime(), ended_at: null, seconds: 0, summary: null, transcript: null }),
  contacts: () => ({ name: null, phone: null, email: null, company: null, preferences: null, notes: null, source: 'manuale', last_contact_at: null, created_at: sqlTime(), updated_at: null }),
  memories: () => ({ kind: 'nota', source: 'conversazione', created_at: sqlTime() }),
  tasks: () => ({ status: 'queued', result: null, created_at: sqlTime(), finished_at: null }),
  audit: () => ({ target: null, created_at: sqlTime() }),
};

export const withDefaults = (t: Table, row: Row) => {
  const out: Row = { ...(DEFAULTS[t]?.() ?? {}) };
  for (const [k, v] of Object.entries(row)) if (v !== undefined) out[k] = v;
  return out;
};

const cmp = (a: unknown, b: unknown) => {
  if (a === b) return 0;
  if (a === null || a === undefined) return -1;
  if (b === null || b === undefined) return 1;
  return (a as number | string) < (b as number | string) ? -1 : 1;
};

export const matchesWhere = (r: Row, where: Row = {}) => Object.entries(where).every(([k, v]) => (v === null ? r[k] === null || r[k] === undefined : r[k] === v));

export const inRange = (r: Row, range?: Range) => {
  if (!range) return true;
  const v = r[range.field];
  if (v === null || v === undefined) return false;
  return (
    (range.gt === undefined || v > range.gt) &&
    (range.gte === undefined || v >= range.gte) &&
    (range.lt === undefined || v < range.lt) &&
    (range.lte === undefined || v <= range.lte)
  );
};

/** Ricerca completa: il database filtra uguaglianze e intervallo, il resto avviene qui. */
export async function find<T = Row>(db: Store, t: Table, q: Query = {}): Promise<T[]> {
  let rows = await db.query(t, { where: q.where, range: q.range });
  if (q.filter) rows = rows.filter(q.filter);
  const order = q.order ?? [];
  if (order.length)
    rows.sort((a, b) => {
      for (const [f, dir] of order) {
        const c = cmp(a[f], b[f]);
        if (c) return dir === 'asc' ? c : -c;
      }
      return 0;
    });
  if (q.limit !== undefined) rows = rows.slice(0, q.limit);
  return rows as T[];
}

export async function findOne<T = Row>(db: Store, t: Table, q: Query = {}): Promise<T | undefined> {
  return (await find<T>(db, t, { ...q, limit: q.order ? 1 : undefined }))[0];
}

export const count = async (db: Store, t: Table, q: Query = {}) => (await find(db, t, q)).length;

export async function updateWhere(db: Store, t: Table, q: Query, patch: Row) {
  const rows = await find(db, t, q);
  for (const r of rows) await db.update(t, r[keyOf(t)], patch);
  return rows.length;
}

/** Tabelle con i dati di un utente: si cancellano con lui (GDPR). */
export const USER_TABLES: Table[] = ['transactions', 'appointments', 'contacts', 'messages', 'emails', 'calls', 'memories', 'tasks'];

export async function deleteUser(db: Store, userId: number) {
  for (const t of USER_TABLES) await db.removeWhere(t, { user_id: userId });
  await db.remove('kv', `chat-log:${userId}`);
  await db.remove('subscriptions', userId);
  await db.remove('settings', userId);
  await db.remove('users', userId);
}

/** Valori temporanei condivisi tra le istanze (sessioni vocali, chiamate in uscita in attesa). */
export async function kvSet(db: Store, key: string, value: unknown, ttlMs: number) {
  await db.put('kv', key, { key, value: JSON.stringify(value), expires_at: Date.now() + ttlMs });
}
export async function kvGet<T>(db: Store, key: string): Promise<T | undefined> {
  const r = await db.get('kv', key);
  if (!r || (r.expires_at && r.expires_at < Date.now())) return undefined;
  try {
    return JSON.parse(r.value) as T;
  } catch {
    return undefined;
  }
}
export const kvDelete = (db: Store, key: string) => db.remove('kv', key);

export const DEFAULT_PLANS = [
  { id: 'start', name: 'Start', price_cents: 1900, minutes: 150, ai_credits: 500, description: 'Assistente personale, 150 minuti voce/telefono' },
  { id: 'pro', name: 'Pro', price_cents: 4900, minutes: 450, ai_credits: 3000, description: 'Segretaria telefonica + WhatsApp, 450 minuti' },
  { id: 'business', name: 'Business', price_cents: 12900, minutes: 1300, ai_credits: 10000, description: 'Centralino SIP, 1300 minuti, Modalità Pro' },
];
/** Minuti del listino precedente: i piani mai modificati dall'admin passano al listino nuovo. */
const OLD_PLAN_MINUTES: Record<string, number> = { start: 60, pro: 300, business: 1000 };

/** Piani predefiniti e account amministratore (ADMIN_EMAIL / ADMIN_PASSWORD). */
export async function initStore(db: Store) {
  for (const p of DEFAULT_PLANS) {
    const cur = await db.get('plans', p.id);
    if (!cur) await db.put('plans', p.id, withDefaults('plans', p));
    else {
      const old = String(OLD_PLAN_MINUTES[p.id]);
      const untouched = cur.minutes === OLD_PLAN_MINUTES[p.id] && cur.price_cents === p.price_cents && cur.ai_credits === p.ai_credits
        && cur.description === p.description.replace(String(p.minutes), old);
      if (untouched) await db.update('plans', p.id, { minutes: p.minutes, description: p.description });
    }
  }
  if (!config.adminPassword) return;
  const existing = await findOne<{ id: number; password_hash: string; role: string; status: string }>(db, 'users', { where: { email: config.adminEmail } });
  if (existing) {
    const same = existing.password_hash ? await bcrypt.compare(config.adminPassword, existing.password_hash) : false;
    if (!same || existing.role !== 'admin' || existing.status !== 'active')
      await db.update('users', existing.id, { password_hash: same ? existing.password_hash : bcrypt.hashSync(config.adminPassword, 10), role: 'admin', status: 'active' });
  } else {
    const id = await db.insert('users', withDefaults('users', { email: config.adminEmail, name: 'Amministratore', password_hash: bcrypt.hashSync(config.adminPassword, 10), role: 'admin' }));
    await db.put('subscriptions', id, withDefaults('subscriptions', { user_id: id }));
  }
}

/** Firestore se è configurato Firebase (o l'emulatore), altrimenti SQLite locale. */
export async function createStore(): Promise<Store> {
  if (config.firebase.serviceAccount || process.env.FIRESTORE_EMULATOR_HOST) {
    const { firestoreStore } = await import('./firestore.js');
    return firestoreStore();
  }
  const { sqliteStore } = await import('./sqlite.js');
  return sqliteStore();
}
