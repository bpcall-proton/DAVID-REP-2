import { config } from '../config.js';
import { find, kvDelete, kvGet, withDefaults, type DB } from '../store/index.js';
import { mailerConfigured, sendMail } from './mailer.js';

/** I minuti si ricaricano a importo libero (vedi applyTopup): i pacchetti restano per i crediti AI. */
export const PACKS = [
  { id: 'ai1000', kind: 'credits' as const, name: '+1.000 crediti AI', price_cents: 500, amount: 1000 },
  { id: 'ai5000', kind: 'credits' as const, name: '+5.000 crediti AI', price_cents: 1900, amount: 5000 },
];

export interface Pricing {
  /** Costo OpenAI stimato al minuto (centesimi), usato quando il consumo dei token non è misurato. */
  providerCentsPerMinute: number;
  /** Prezzo di vendita al minuto (centesimi): costo più il guadagno aziendale. */
  saleCentsPerMinute: number;
  /** Sotto questi minuti il cliente riceve l'avviso di ricarica. */
  lowMinutes: number;
  minTopupCents: number;
}

export const DEFAULT_PRICING: Pricing = {
  providerCentsPerMinute: Number(process.env.PROVIDER_CENTS_PER_MINUTE ?? 5),
  saleCentsPerMinute: Number(process.env.SALE_CENTS_PER_MINUTE ?? 10),
  lowMinutes: 10,
  minTopupCents: 500,
};

const PRICING_KEY = 'pricing';
const userPriceKey = (userId: number) => `price:user:${userId}`;

export async function getPricing(db: DB): Promise<Pricing> {
  return { ...DEFAULT_PRICING, ...(await kvGet<Partial<Pricing>>(db, PRICING_KEY)) };
}

export async function savePricing(db: DB, p: Pricing) {
  await db.put('kv', PRICING_KEY, { key: PRICING_KEY, value: JSON.stringify(p), expires_at: null });
}

/** Prezzo al minuto deciso dall'admin per un singolo cliente (null = prezzo generale). */
export async function getUserPrice(db: DB, userId: number) {
  return (await kvGet<number>(db, userPriceKey(userId))) ?? null;
}

export async function setUserPrice(db: DB, userId: number, cents: number | null) {
  if (cents === null) await kvDelete(db, userPriceKey(userId));
  else await db.put('kv', userPriceKey(userId), { key: userPriceKey(userId), value: JSON.stringify(cents), expires_at: null });
}

export async function salePriceFor(db: DB, userId: number, pricing?: Pricing) {
  return (await getUserPrice(db, userId)) ?? (pricing ?? (await getPricing(db))).saleCentsPerMinute;
}

/** Consumo di una sessione vocale: token GPT Realtime, oppure secondi GPT-Live più i token del modello di supporto (Luna). */
export interface RealtimeUsage {
  text_in: number;
  text_cached: number;
  audio_in: number;
  audio_cached: number;
  text_out: number;
  audio_out: number;
  live_seconds: number;
  backend_in: number;
  backend_cached: number;
  backend_out: number;
}

type TokenKey = 'text_in' | 'text_cached' | 'audio_in' | 'audio_cached' | 'text_out' | 'audio_out';
type BackendKey = 'backend_in' | 'backend_cached' | 'backend_out';

/** Listino OpenAI gpt-realtime (anche 2.1) in USD per milione di token (sovrascrivibile con REALTIME_USD_PER_M in JSON). */
export const REALTIME_USD_PER_M: Record<TokenKey, number> = {
  text_in: 4,
  text_cached: 0.4,
  audio_in: 32,
  audio_cached: 0.4,
  text_out: 16,
  audio_out: 64,
  ...(process.env.REALTIME_USD_PER_M ? JSON.parse(process.env.REALTIME_USD_PER_M) : {}),
};
/** GPT-Live si paga a durata (USD al minuto di sessione attiva). */
export const LIVE_USD_PER_MINUTE = Number(process.env.LIVE_USD_PER_MINUTE ?? 0.05);
/** Modello di supporto di GPT-Live (gpt-6-luna) in USD per milione di token (sovrascrivibile con BACKEND_USD_PER_M in JSON). */
export const BACKEND_USD_PER_M: Record<BackendKey, number> = {
  backend_in: 0.1,
  backend_cached: 0.01,
  backend_out: 0.5,
  ...(process.env.BACKEND_USD_PER_M ? JSON.parse(process.env.BACKEND_USD_PER_M) : {}),
};
export const EUR_PER_USD = Number(process.env.EUR_PER_USD ?? 0.86);

export const emptyUsage = (): RealtimeUsage => ({
  text_in: 0,
  text_cached: 0,
  audio_in: 0,
  audio_cached: 0,
  text_out: 0,
  audio_out: 0,
  live_seconds: 0,
  backend_in: 0,
  backend_cached: 0,
  backend_out: 0,
});

export function usageFromResponse(u: any): RealtimeUsage {
  const i = u?.input_token_details ?? {};
  const o = u?.output_token_details ?? {};
  const cachedText = Number(i.cached_tokens_details?.text_tokens ?? 0);
  const cachedAudio = Number(i.cached_tokens_details?.audio_tokens ?? 0);
  return {
    ...emptyUsage(),
    text_in: Math.max(0, Number(i.text_tokens ?? 0) - cachedText),
    text_cached: cachedText,
    audio_in: Math.max(0, Number(i.audio_tokens ?? 0) - cachedAudio),
    audio_cached: cachedAudio,
    text_out: Number(o.text_tokens ?? 0),
    audio_out: Number(o.audio_tokens ?? 0),
  };
}

export function addUsage(a: RealtimeUsage, b: RealtimeUsage): RealtimeUsage {
  const out = emptyUsage();
  for (const k of Object.keys(out) as Array<keyof RealtimeUsage>) out[k] = (a[k] || 0) + (b[k] || 0);
  return out;
}

/** Costo reale (token e durata GPT-Live) in centesimi di euro. */
export function usageCostCents(u: Partial<RealtimeUsage>) {
  let usd = ((u.live_seconds || 0) / 60) * LIVE_USD_PER_MINUTE;
  for (const k of Object.keys(REALTIME_USD_PER_M) as TokenKey[]) usd += ((u[k] || 0) / 1e6) * REALTIME_USD_PER_M[k];
  for (const k of Object.keys(BACKEND_USD_PER_M) as BackendKey[]) usd += ((u[k] || 0) / 1e6) * BACKEND_USD_PER_M[k];
  return usd * 100 * EUR_PER_USD;
}

const hasTokens = (u?: RealtimeUsage) => Boolean(u && Object.values(u).some((n) => n > 0));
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

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Minuti che il cliente riceve per un importo, al suo prezzo al minuto. */
export const minutesFor = (amountCents: number, saleCentsPerMinute: number) => round2(amountCents / saleCentsPerMinute);

/** Ricarica a importo libero: i minuti dipendono da quanto carica e dal prezzo al minuto fissato al momento dell'ordine. */
export async function applyTopup(db: DB, userId: number, amountCents: number, saleCentsPerMinute: number, externalId?: string) {
  if (!(amountCents > 0) || !(saleCentsPerMinute > 0)) throw new Error('Ricarica non valida');
  await getSubscription(db, userId);
  const minutes = minutesFor(amountCents, saleCentsPerMinute);
  const ok = await addTransaction(db, {
    user_id: userId,
    kind: 'topup_credit',
    description: `Ricarica ${(amountCents / 100).toFixed(2).replace('.', ',')} € a ${(saleCentsPerMinute / 100).toFixed(3).replace('.', ',')} €/min`,
    amount_cents: amountCents,
    minutes,
    external_id: externalId ?? null,
  });
  if (!ok) return false;
  await db.adjust('subscriptions', userId, { minutes_left: minutes });
  return true;
}

export async function applyPack(db: DB, userId: number, packId: string, externalId?: string) {
  const pack = PACKS.find((p) => p.id === packId);
  if (!pack) throw new Error('Pacchetto inesistente');
  await getSubscription(db, userId);
  const ok = await addTransaction(db, {
    user_id: userId,
    kind: 'topup_ai',
    description: pack.name,
    amount_cents: pack.price_cents,
    credits: pack.amount,
    external_id: externalId ?? null,
  });
  if (!ok) return false;
  await db.adjust('subscriptions', userId, { credits_left: pack.amount });
  return true;
}

export async function adminCredit(db: DB, userId: number, minutes: number, credits: number, note: string) {
  await getSubscription(db, userId);
  await addTransaction(db, { user_id: userId, kind: 'admin_credit', description: note || 'Accredito amministratore', minutes, credits });
  await db.adjust('subscriptions', userId, { minutes_left: minutes, credits_left: credits }, 0);
}

/** Scala i minuti; con i token misurati registra il costo OpenAI reale, altrimenti quello stimato al minuto. */
export async function consumeMinutes(db: DB, userId: number, seconds: number, channel: 'voce' | 'telefono', usage?: RealtimeUsage) {
  if (seconds <= 0 && !hasTokens(usage)) return getSubscription(db, userId);
  const minutes = round2(Math.max(0, seconds) / 60);
  const [before, pricing] = await Promise.all([getSubscription(db, userId), getPricing(db)]);
  const measured = hasTokens(usage);
  await addTransaction(db, {
    user_id: userId,
    kind: 'usage_minutes',
    description: channel === 'telefono' ? 'Telefonata' : 'Conversazione vocale',
    minutes: -minutes,
    provider_cost_cents: measured ? usageCostCents(usage!) : minutes * pricing.providerCentsPerMinute,
    measured: measured ? 1 : 0,
  });
  await db.adjust('subscriptions', userId, { minutes_left: -minutes }, 0);
  const after = await getSubscription(db, userId);
  await warnLowBalance(db, userId, before.minutes_left, after.minutes_left, pricing).catch((e) => console.error('[david] avviso minuti', (e as Error).message));
  return after;
}

/** Avvisa il cliente (email) quando scende sotto la soglia e quando i minuti finiscono, una volta per passaggio. */
export async function warnLowBalance(db: DB, userId: number, before: number, after: number, pricing: Pricing) {
  const kind = before > 0 && after <= 0 ? 'empty' : before > pricing.lowMinutes && after <= pricing.lowMinutes ? 'low' : null;
  if (!kind) return null;
  if (!(await db.claim(`lowbal:${userId}:${kind}:${Math.floor(Date.now() / 3600000)}`, 2 * 3600000))) return null;
  const user = (await db.get('users', userId)) as { email: string; name: string } | undefined;
  if (!user?.email || !mailerConfigured()) return kind;
  const left = after.toFixed(1).replace('.', ',');
  const subject = kind === 'empty' ? 'I tuoi minuti sono finiti' : `I tuoi crediti stanno per finire: hai ancora ${left} minuti`;
  const text =
    kind === 'empty'
      ? `Ciao ${user.name || ''},\nhai esaurito i minuti di David: Sofia non può più rispondere né telefonare finché non ricarichi.\nRicarica qui: ${config.publicUrl}/servizio`
      : `Ciao ${user.name || ''},\ni tuoi crediti stanno per finire: hai ancora ${left} minuti di voce e telefono.\nRicarica ora per non interrompere il servizio: ${config.publicUrl}/servizio`;
  await sendMail(undefined, user.email, subject, text);
  return kind;
}

export async function consumeCredits(db: DB, userId: number, credits: number, description: string) {
  if (credits <= 0) return true;
  const sub = await getSubscription(db, userId);
  if (sub.credits_left < credits) return false;
  await Promise.all([
    addTransaction(db, { user_id: userId, kind: 'usage_ai', description, credits: -credits, provider_cost_cents: credits * PROVIDER_CENTS_PER_CREDIT }),
    db.adjust('subscriptions', userId, { credits_left: -credits }, 0),
  ]);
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
  /** Minuti e costo misurati dai token OpenAI: danno il costo reale al minuto. */
  measured_minutes: number;
  measured_cost_cents: number;
}

export function economicsOf(rows: Array<{ kind: string; amount_cents: number; provider_cost_cents: number; minutes: number; credits: number; measured?: number }>): Economics {
  const e: Economics = {
    revenue_cents: 0,
    provider_cost_cents: 0,
    minutes_used: 0,
    credits_used: 0,
    ai_topups_cents: 0,
    minute_topups_cents: 0,
    measured_minutes: 0,
    measured_cost_cents: 0,
  };
  for (const t of rows) {
    if (t.amount_cents > 0) e.revenue_cents += t.amount_cents;
    e.provider_cost_cents += t.provider_cost_cents || 0;
    if (t.kind === 'usage_minutes') e.minutes_used -= t.minutes;
    if (t.kind === 'usage_ai') e.credits_used -= t.credits;
    if (t.kind === 'topup_ai') e.ai_topups_cents += t.amount_cents;
    if (t.kind === 'topup_minutes' || t.kind === 'topup_credit') e.minute_topups_cents += t.amount_cents;
    if (t.kind === 'usage_minutes' && t.measured) {
      e.measured_minutes -= t.minutes;
      e.measured_cost_cents += t.provider_cost_cents || 0;
    }
  }
  return e;
}

export async function userEconomics(db: DB, userId: number) {
  return economicsOf(await find(db, 'transactions', { where: { user_id: userId } }));
}
