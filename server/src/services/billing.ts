import type { DB } from '../db.js';

export const PACKS = [
  { id: 'min30', kind: 'minutes' as const, name: '+30 minuti', price_cents: 900, amount: 30 },
  { id: 'min120', kind: 'minutes' as const, name: '+120 minuti', price_cents: 2900, amount: 120 },
  { id: 'ai1000', kind: 'credits' as const, name: '+1.000 crediti AI', price_cents: 500, amount: 1000 },
  { id: 'ai5000', kind: 'credits' as const, name: '+5.000 crediti AI', price_cents: 1900, amount: 5000 },
];

/** Costo stimato del provider in centesimi per minuto di voce (OpenAI Realtime + SIP). */
export const PROVIDER_CENTS_PER_MINUTE = Number(process.env.PROVIDER_CENTS_PER_MINUTE ?? 8);
/** Costo stimato del provider in centesimi per credito AI. */
export const PROVIDER_CENTS_PER_CREDIT = Number(process.env.PROVIDER_CENTS_PER_CREDIT ?? 0.1);

export const CREDIT_COST = {
  tool: 1,
  web_search: 5,
  task: 20,
  text_reply: 3,
  summary: 3,
} as const;

export interface Plan {
  id: string;
  name: string;
  price_cents: number;
  minutes: number;
  ai_credits: number;
  period_days: number;
  active: number;
  description: string;
}

export interface Subscription {
  user_id: number;
  plan_id: string | null;
  minutes_left: number;
  credits_left: number;
  renews_at: string | null;
  auto_renew: number;
  status: string;
}

export function getSubscription(db: DB, userId: number): Subscription {
  let sub = db.prepare('SELECT * FROM subscriptions WHERE user_id = ?').get(userId) as Subscription | undefined;
  if (!sub) {
    db.prepare('INSERT INTO subscriptions (user_id) VALUES (?)').run(userId);
    sub = db.prepare('SELECT * FROM subscriptions WHERE user_id = ?').get(userId) as Subscription;
  }
  return sub;
}

function addDays(iso: string | null, days: number, now = new Date()) {
  const base = iso && new Date(iso) > now ? new Date(iso) : now;
  return new Date(base.getTime() + days * 86400000).toISOString();
}

export function activatePlan(db: DB, userId: number, planId: string, externalId?: string, now = new Date()) {
  const plan = db.prepare('SELECT * FROM plans WHERE id = ?').get(planId) as Plan | undefined;
  if (!plan) throw new Error('Piano inesistente');
  const sub = getSubscription(db, userId);
  const tx = db.transaction(() => {
    const inserted = db
      .prepare(
        "INSERT OR IGNORE INTO transactions (user_id, kind, description, amount_cents, minutes, credits, external_id) VALUES (?, 'subscription', ?, ?, ?, ?, ?)",
      )
      .run(userId, `Piano ${plan.name}`, plan.price_cents, plan.minutes, plan.ai_credits, externalId ?? null);
    if (inserted.changes === 0) return false;
    db.prepare(
      "UPDATE subscriptions SET plan_id = ?, minutes_left = minutes_left + ?, credits_left = credits_left + ?, renews_at = ?, status = 'active' WHERE user_id = ?",
    ).run(plan.id, plan.minutes, plan.ai_credits, addDays(sub.plan_id === plan.id ? sub.renews_at : null, plan.period_days, now), userId);
    return true;
  });
  return tx();
}

export function applyPack(db: DB, userId: number, packId: string, externalId?: string) {
  const pack = PACKS.find((p) => p.id === packId);
  if (!pack) throw new Error('Pacchetto inesistente');
  getSubscription(db, userId);
  const tx = db.transaction(() => {
    const kind = pack.kind === 'minutes' ? 'topup_minutes' : 'topup_ai';
    const inserted = db
      .prepare(
        'INSERT OR IGNORE INTO transactions (user_id, kind, description, amount_cents, minutes, credits, external_id) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(userId, kind, pack.name, pack.price_cents, pack.kind === 'minutes' ? pack.amount : 0, pack.kind === 'credits' ? pack.amount : 0, externalId ?? null);
    if (inserted.changes === 0) return false;
    const col = pack.kind === 'minutes' ? 'minutes_left' : 'credits_left';
    db.prepare(`UPDATE subscriptions SET ${col} = ${col} + ? WHERE user_id = ?`).run(pack.amount, userId);
    return true;
  });
  return tx();
}

export function adminCredit(db: DB, userId: number, minutes: number, credits: number, note: string) {
  getSubscription(db, userId);
  db.prepare("INSERT INTO transactions (user_id, kind, description, minutes, credits) VALUES (?, 'admin_credit', ?, ?, ?)").run(
    userId,
    note || 'Accredito amministratore',
    minutes,
    credits,
  );
  db.prepare('UPDATE subscriptions SET minutes_left = MAX(0, minutes_left + ?), credits_left = MAX(0, credits_left + ?) WHERE user_id = ?').run(
    minutes,
    credits,
    userId,
  );
}

export function consumeMinutes(db: DB, userId: number, seconds: number, channel: 'voce' | 'telefono') {
  if (seconds <= 0) return getSubscription(db, userId);
  const minutes = Math.round((seconds / 60) * 100) / 100;
  db.prepare(
    "INSERT INTO transactions (user_id, kind, description, minutes, provider_cost_cents) VALUES (?, 'usage_minutes', ?, ?, ?)",
  ).run(userId, channel === 'telefono' ? 'Telefonata' : 'Conversazione vocale', -minutes, minutes * PROVIDER_CENTS_PER_MINUTE);
  db.prepare('UPDATE subscriptions SET minutes_left = MAX(0, minutes_left - ?) WHERE user_id = ?').run(minutes, userId);
  return getSubscription(db, userId);
}

export function consumeCredits(db: DB, userId: number, credits: number, description: string) {
  if (credits <= 0) return true;
  const sub = getSubscription(db, userId);
  if (sub.credits_left < credits) return false;
  db.prepare("INSERT INTO transactions (user_id, kind, description, credits, provider_cost_cents) VALUES (?, 'usage_ai', ?, ?, ?)").run(
    userId,
    description,
    -credits,
    credits * PROVIDER_CENTS_PER_CREDIT,
  );
  db.prepare('UPDATE subscriptions SET credits_left = MAX(0, credits_left - ?) WHERE user_id = ?').run(credits, userId);
  return true;
}

export function canUseVoice(db: DB, userId: number) {
  const sub = getSubscription(db, userId);
  return sub.minutes_left > 0 && sub.status !== 'expired';
}

/** Scadenza piani: con rinnovo automatico in modalità demo il piano si rinnova, altrimenti passa a "scaduto". */
export function expireSubscriptions(db: DB, now = new Date()) {
  const due = db
    .prepare("SELECT * FROM subscriptions WHERE status = 'active' AND renews_at IS NOT NULL AND renews_at <= ?")
    .all(now.toISOString()) as Subscription[];
  for (const s of due) db.prepare("UPDATE subscriptions SET status = 'expired' WHERE user_id = ?").run(s.user_id);
  return due.length;
}

export function userEconomics(db: DB, userId: number) {
  return db
    .prepare(
      `SELECT
        COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents END), 0) AS revenue_cents,
        COALESCE(SUM(provider_cost_cents), 0) AS provider_cost_cents,
        COALESCE(-SUM(CASE WHEN kind = 'usage_minutes' THEN minutes END), 0) AS minutes_used,
        COALESCE(-SUM(CASE WHEN kind = 'usage_ai' THEN credits END), 0) AS credits_used,
        COALESCE(SUM(CASE WHEN kind = 'topup_ai' THEN amount_cents END), 0) AS ai_topups_cents,
        COALESCE(SUM(CASE WHEN kind = 'topup_minutes' THEN amount_cents END), 0) AS minute_topups_cents
      FROM transactions WHERE user_id = ?`,
    )
    .get(userId) as {
    revenue_cents: number;
    provider_cost_cents: number;
    minutes_used: number;
    credits_used: number;
    ai_topups_cents: number;
    minute_topups_cents: number;
  };
}
