import { config } from '../config.js';
import { openDb, type SqliteDB } from '../db.js';
import { keyOf, type Query, type Row, type Store, type Table } from './index.js';

const ident = (s: string) => {
  if (!/^[a-z_][a-z0-9_]*$/i.test(s)) throw new Error(`Nome campo non valido: ${s}`);
  return s;
};

export function sqliteStore(path = config.dbPath, existing?: SqliteDB): Store & { sqlite: SqliteDB } {
  const db = existing ?? openDb(path);
  const colsCache = new Map<string, Set<string>>();
  const cols = (t: Table) => {
    let c = colsCache.get(t);
    if (!c) {
      c = new Set((db.prepare(`PRAGMA table_info(${ident(t)})`).all() as Array<{ name: string }>).map((x) => x.name));
      colsCache.set(t, c);
    }
    return c;
  };
  const clean = (t: Table, row: Row) => Object.entries(row).filter(([k, v]) => cols(t).has(k) && v !== undefined);

  const whereSql = (q: Pick<Query, 'where' | 'range'>) => {
    const parts: string[] = [];
    const params: unknown[] = [];
    for (const [k, v] of Object.entries(q.where ?? {})) {
      if (v === null) parts.push(`${ident(k)} IS NULL`);
      else {
        parts.push(`${ident(k)} = ?`);
        params.push(v);
      }
    }
    const r = q.range;
    if (r) {
      const f = ident(r.field);
      for (const [op, v] of [['>', r.gt], ['>=', r.gte], ['<', r.lt], ['<=', r.lte]] as const)
        if (v !== undefined) {
          parts.push(`${f} ${op} ?`);
          params.push(v);
        }
    }
    return { sql: parts.length ? ` WHERE ${parts.join(' AND ')}` : '', params };
  };

  return {
    kind: 'sqlite',
    sqlite: db,
    async insert(t, row) {
      const e = clean(t, row).filter(([k]) => k !== 'id');
      const r = db
        .prepare(`INSERT INTO ${ident(t)} (${e.map(([k]) => ident(k)).join(', ')}) VALUES (${e.map(() => '?').join(', ')})`)
        .run(...e.map(([, v]) => v as never));
      return Number(r.lastInsertRowid);
    },
    async put(t, key, row) {
      const k = keyOf(t);
      const e = clean(t, { ...row, [k]: key });
      const set = e.filter(([c]) => c !== k);
      db.prepare(
        `INSERT INTO ${ident(t)} (${e.map(([c]) => ident(c)).join(', ')}) VALUES (${e.map(() => '?').join(', ')})` +
          (set.length ? ` ON CONFLICT(${ident(k)}) DO UPDATE SET ${set.map(([c]) => `${ident(c)} = excluded.${ident(c)}`).join(', ')}` : ` ON CONFLICT(${ident(k)}) DO NOTHING`),
      ).run(...e.map(([, v]) => v as never));
    },
    async get(t, key) {
      return db.prepare(`SELECT * FROM ${ident(t)} WHERE ${ident(keyOf(t))} = ?`).get(key) as Row | undefined;
    },
    async query(t, q) {
      const w = whereSql(q);
      return db.prepare(`SELECT * FROM ${ident(t)}${w.sql}`).all(...(w.params as never[])) as Row[];
    },
    async update(t, key, patch) {
      const e = clean(t, patch).filter(([c]) => c !== keyOf(t));
      if (!e.length) return;
      db.prepare(`UPDATE ${ident(t)} SET ${e.map(([c]) => `${ident(c)} = ?`).join(', ')} WHERE ${ident(keyOf(t))} = ?`).run(...e.map(([, v]) => v as never), key);
    },
    async remove(t, key) {
      db.prepare(`DELETE FROM ${ident(t)} WHERE ${ident(keyOf(t))} = ?`).run(key);
    },
    async removeWhere(t, where) {
      const w = whereSql({ where });
      return db.prepare(`DELETE FROM ${ident(t)}${w.sql}`).run(...(w.params as never[])).changes;
    },
    async adjust(t, key, deltas, min) {
      const e = Object.entries(deltas);
      if (!e.length) return;
      const set = e.map(([c]) => (min === undefined ? `${ident(c)} = ${ident(c)} + ?` : `${ident(c)} = MAX(${Number(min)}, ${ident(c)} + ?)`));
      db.prepare(`UPDATE ${ident(t)} SET ${set.join(', ')} WHERE ${ident(keyOf(t))} = ?`).run(...e.map(([, v]) => v), key);
    },
    async claim(key, ttlMs) {
      const k = `claim:${key}`;
      const exp = ttlMs ? Date.now() + ttlMs : null;
      if (db.prepare('INSERT OR IGNORE INTO kv (key, value, expires_at) VALUES (?, ?, ?)').run(k, '1', exp).changes) return true;
      return db.prepare('UPDATE kv SET expires_at = ? WHERE key = ? AND expires_at IS NOT NULL AND expires_at < ?').run(exp, k, Date.now()).changes > 0;
    },
    async close() {
      db.close();
    },
  };
}
