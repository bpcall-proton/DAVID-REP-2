import Database from 'better-sqlite3';
import { config } from './config.js';

export type SqliteDB = Database.Database;

const schema = `
CREATE TABLE IF NOT EXISTS plans (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  price_cents INTEGER NOT NULL,
  minutes INTEGER NOT NULL,
  ai_credits INTEGER NOT NULL,
  period_days INTEGER NOT NULL DEFAULT 30,
  active INTEGER NOT NULL DEFAULT 1,
  description TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  status TEXT NOT NULL DEFAULT 'active',
  phone_number TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);
CREATE TABLE IF NOT EXISTS subscriptions (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  plan_id TEXT REFERENCES plans(id),
  minutes_left REAL NOT NULL DEFAULT 0,
  credits_left REAL NOT NULL DEFAULT 0,
  renews_at TEXT,
  auto_renew INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'none'
);
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  description TEXT NOT NULL,
  amount_cents INTEGER NOT NULL DEFAULT 0,
  minutes REAL NOT NULL DEFAULT 0,
  credits REAL NOT NULL DEFAULT 0,
  provider_cost_cents REAL NOT NULL DEFAULT 0,
  external_id TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS tx_external ON transactions(external_id) WHERE external_id IS NOT NULL;
CREATE TABLE IF NOT EXISTS settings (
  user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  data TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  starts_at TEXT NOT NULL,
  ends_at TEXT NOT NULL,
  contact_name TEXT,
  contact_email TEXT,
  contact_phone TEXT,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'assistente',
  reminded_24h INTEGER NOT NULL DEFAULT 0,
  reminded_1h INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  direction TEXT NOT NULL,
  counterpart TEXT NOT NULL,
  subject TEXT,
  body TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sent',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS emails (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  folder TEXT NOT NULL,
  uid INTEGER,
  message_id TEXT NOT NULL,
  in_reply_to TEXT,
  from_name TEXT,
  from_addr TEXT,
  to_addr TEXT,
  cc TEXT,
  subject TEXT,
  date TEXT NOT NULL,
  snippet TEXT,
  body_text TEXT,
  body_html TEXT,
  attachments TEXT,
  seen INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (user_id, folder, message_id)
);
CREATE INDEX IF NOT EXISTS emails_user_date ON emails (user_id, folder, date);
CREATE TABLE IF NOT EXISTS calls (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  call_id TEXT UNIQUE,
  direction TEXT NOT NULL,
  caller TEXT,
  callee TEXT,
  started_at TEXT NOT NULL DEFAULT (datetime('now')),
  ended_at TEXT,
  seconds INTEGER NOT NULL DEFAULT 0,
  summary TEXT,
  transcript TEXT
);
CREATE TABLE IF NOT EXISTS contacts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT,
  phone TEXT,
  email TEXT,
  company TEXT,
  preferences TEXT,
  notes TEXT,
  source TEXT NOT NULL DEFAULT 'manuale',
  last_contact_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS contacts_user ON contacts (user_id);
CREATE TABLE IF NOT EXISTS memories (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  content TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  prompt TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  result TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS kv (
  key TEXT PRIMARY KEY,
  value TEXT,
  expires_at INTEGER
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  actor_id INTEGER,
  action TEXT NOT NULL,
  target TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
`;

export function openDb(path = config.dbPath): SqliteDB {
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  db.exec(schema);
  migrate(db);
  return db;
}

/** Colonne aggiunte dopo la prima versione: le crea sui database esistenti. */
function migrate(db: SqliteDB) {
  const add = (table: string, column: string, def: string) => {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${def}`);
  };
  add('appointments', 'location', 'TEXT');
  add('appointments', 'all_day', 'INTEGER NOT NULL DEFAULT 0');
  add('appointments', 'color', 'TEXT');
  add('appointments', 'google_event_id', 'TEXT');
  add('appointments', 'reminder_channel', 'TEXT');
  add('appointments', 'updated_at', 'TEXT');
  add('memories', 'kind', "TEXT NOT NULL DEFAULT 'nota'");
  add('memories', 'source', "TEXT NOT NULL DEFAULT 'conversazione'");
  add('users', 'firebase_uid', 'TEXT');
  add('transactions', 'measured', 'INTEGER NOT NULL DEFAULT 0');
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS appointments_google ON appointments (user_id, google_event_id) WHERE google_event_id IS NOT NULL');
  if ((db.pragma('user_version', { simple: true }) as number) < 1) {
    renameToSofia(db);
    db.pragma('user_version = 1');
  }
}

/** Una sola volta: l'assistente si chiamava David come il programma, chi non l'aveva rinominata passa a Sofia. */
export function renameToSofia(db: SqliteDB) {
  db.exec(`
    UPDATE settings SET data = json_set(data, '$.profile.assistantName', 'Sofia') WHERE json_extract(data, '$.profile.assistantName') = 'David';
    UPDATE settings SET data = json_set(data, '$.profile.wakeWord', 'sofia') WHERE lower(json_extract(data, '$.profile.wakeWord')) = 'david';
    UPDATE settings SET data = json_set(data, '$.profile.phoneGreeting', 'Buongiorno, sono Sofia, l’assistente virtuale. Come posso aiutarla?')
      WHERE json_extract(data, '$.profile.phoneGreeting') = 'Buongiorno, sono l’assistente virtuale. Come posso aiutarla?';
  `);
}
