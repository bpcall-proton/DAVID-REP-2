import { find, withDefaults, type DB } from '../store/index.js';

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

export async function getSubscription(db: DB, userId: number): Promise<Subscription> {
  let sub = (await db.get('subscriptions', userId)) as Subscription | undefined;
  if (!sub) {
    await db.put('subscriptions', userId, withDefaults('subscriptions', { user_id: userId }));
    sub = (await db.get('subscriptions', userId)) as Subscription;
  }
  return sub;
}

function addDays(iso: string | null, days: number, now = new Date()) {
  const base = iso && new Date(iso) > now ? new Date(iso) : now;
  return new Date(base.getTime() + days * 86400000).toISOString();
}

/** Registra un movimento; con un id esterno (pagamento Stripe) lo registra una sola volta. */
async function addTransaction(db: DB, row: Record<string, unknown>) {
  if (row.external_id && !(await db.claim(`tx:${row.external_id}`))) return false;
  await db.insert('transactions', withDefaults('transactions', row));
  return true;
}

export async function activatePlan(db: DB, userId: number, planId: string, externalId?: string, now = new Date()) {
  const plan = (await db.get('plans', planId)) as Plan | undefined;
  if (!plan) throw new Error('Piano inesistente');
  const sub = await getSubscription(db, userId);
  const ok = await addTransaction(db, {
    user_id: userId,
    kind: 'subscription',
    description: `Piano ${plan.name}`,
    amount_cents: plan.price_cents,
    minutes: plan.minutes,
    credits: plan.ai_credits,
    external_id: externalId ?? null,
  });
  if (!ok) return false;
  await db.adjust('subscriptions', userId, { minutes_left: plan.minutes, credits_left: plan.ai_credits });
  await db.update('subscriptions', userId, { plan_id: plan.id, renews_at: addDays(sub.plan_id === plan.id ? sub.renews_at : null, plan.period_days, now), status: 'active' });
  return true;
}

export async function applyPack(db: DB, userId: number, packId: string, externalId?: string) {
  const pack = PACKS.find((p) => p.id === packId);
  if (!pack) throw new Error('Pacchetto inesistente');
  await getSubscription(db, userId);
  const ok = await addTransaction(db, {
    user_id: userId,
    kind: pack.kind === 'minutes' ? 'topup_minutes' : 'topup_ai',
    description: pack.name,
    amount_cents: pack.price_cents,
    minutes: pack.kind === 'minutes' ? pack.amount : 0,
    credits: pack.kind === 'credits' ? pack.amount : 0,
    external_id: externalId ?? null,
  });
  if (!ok) return false;
  await db.adjust('subscriptions', userId, { [pack.kind === 'minutes' ? 'minutes_left' : 'credits_left']: pack.amount });
  return true;
}

export async function adminCredit(db: DB, userId: number, minutes: number, credits: number, note: string) {
  await getSubscription(db, userId);
  await addTransaction(db, { user_id: userId, kind: 'admin_credit', description: note || 'Accredito amministratore', minutes, credits });
  await db.adjust('subscriptions', userId, { minutes_left: minutes, credits_left: credits }, 0);
}

export async function consumeMinutes(db: DB, userId: number, seconds: number, channel: 'voce' | 'telefono') {
  if (seconds <= 0) return getSubscription(db, userId);
  const minutes = Math.round((seconds / 60) * 100) / 100;
  await addTransaction(db, {
    user_id: userId,
    kind: 'usage_minutes',
    description: channel === 'telefono' ? 'Telefonata' : 'Conversazione vocale',
    minutes: -minutes,
    provider_cost_cents: minutes * PROVIDER_CENTS_PER_MINUTE,
  });
  await db.adjust('subscriptions', userId, { minutes_left: -minutes }, 0);
  return getSubscription(db, userId);
}

export async function consumeCredits(db: DB, userId: number, credits: number, description: string) {
  if (credits <= 0) return true;
  const sub = await getSubscription(db, userId);
  if (sub.credits_left < credits) return false;
  await addTransaction(db, { user_id: userId, kind: 'usage_ai', description, credits: -credits, provider_cost_cents: credits * PROVIDER_CENTS_PER_CREDIT });
  await db.adjust('subscriptions', userId, { credits_left: -credits }, 0);
  return true;
}

export async function canUseVoice(db: DB, userId: number) {
  const sub = await getSubscription(db, userId);
  return sub.minutes_left > 0 && sub.status !== 'expired';
}

/** Scadenza piani: a fine periodo il piano passa a "scaduto". */
export async function expireSubscriptions(db: DB, now = new Date()) {
  const due = await find<Subscription>(db, 'subscriptions', { where: { status: 'active' }, filter: (s) => Boolean(s.renews_at) && s.renews_at <= now.toISOString() });
  for (const s of due) await db.update('subscriptions', s.user_id, { status: 'expired' });
  return due.length;
}

export interface Economics {
  revenue_cents: number;
  provider_cost_cents: number;
  minutes_used: number;
  credits_used: number;
  ai_topups_cents: number;
  minute_topups_cents: number;
}

export function economicsOf(rows: Array<{ kind: string; amount_cents: number; provider_cost_cents: number; minutes: number; credits: number }>): Economics {
  const e: Economics = { revenue_cents: 0, provider_cost_cents: 0, minutes_used: 0, credits_used: 0, ai_topups_cents: 0, minute_topups_cents: 0 };
  for (const t of rows) {
    if (t.amount_cents > 0) e.revenue_cents += t.amount_cents;
    e.provider_cost_cents += t.provider_cost_cents || 0;
    if (t.kind === 'usage_minutes') e.minutes_used -= t.minutes;
    if (t.kind === 'usage_ai') e.credits_used -= t.credits;
    if (t.kind === 'topup_ai') e.ai_topups_cents += t.amount_cents;
    if (t.kind === 'topup_minutes') e.minute_topups_cents += t.amount_cents;
  }
  return e;
}

export async function userEconomics(db: DB, userId: number) {
  return economicsOf(await find(db, 'transactions', { where: { user_id: userId } }));
}
