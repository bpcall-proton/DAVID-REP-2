import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { count, deleteUser, find, sqlTime, withDefaults, type DB } from '../store/index.js';
import { adminCredit, economicsOf, getPricing, getSubscription, getUserPrice, savePricing, setUserPrice, userEconomics } from '../services/billing.js';
import { getSettings, saveSettings } from '../services/settings.js';
import { config } from '../config.js';

const keyHint = (k: string) => (k ? `sk-…${k.slice(-4)}` : null);

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export const adminRoutes =
  (db: DB, auth: { requireAdmin: Guard }): FastifyPluginAsync =>
  async (app) => {
    app.addHook('preHandler', auth.requireAdmin);
    const audit = (req: FastifyRequest, action: string, target: string) =>
      db.insert('audit', withDefaults('audit', { actor_id: req.user!.id, action, target }));

    app.get('/stats', async () => {
      const month = new Date();
      month.setUTCDate(1);
      month.setUTCHours(0, 0, 0, 0);
      const m = sqlTime(month);
      const since30 = sqlTime(new Date(Date.now() - 30 * 86400000));
      const [users, subs, plans, txs, calls] = await Promise.all([
        find<{ status: string }>(db, 'users'),
        find<{ status: string; plan_id: string | null }>(db, 'subscriptions', { where: { status: 'active' } }),
        find<{ id: string; price_cents: number }>(db, 'plans'),
        find<{ kind: string; amount_cents: number; provider_cost_cents: number; minutes: number; created_at: string }>(db, 'transactions', {
          range: { field: 'created_at', gte: since30 < m ? since30 : m },
        }),
        count(db, 'calls', { range: { field: 'started_at', gte: m } }),
      ]);
      const price = new Map(plans.map((p) => [p.id, p.price_cents]));
      const monthTx = txs.filter((t) => t.created_at >= m);
      const sum = (rows: typeof txs, f: (t: (typeof txs)[number]) => number) => rows.reduce((a, t) => a + (f(t) || 0), 0);
      const days = new Map<string, { day: string; revenue_cents: number; minutes: number }>();
      for (const t of txs.filter((x) => x.created_at >= since30)) {
        const day = t.created_at.slice(0, 10);
        const d = days.get(day) ?? { day, revenue_cents: 0, minutes: 0 };
        if (t.amount_cents > 0) d.revenue_cents += t.amount_cents;
        if (t.kind === 'usage_minutes') d.minutes -= t.minutes;
        days.set(day, d);
      }
      return {
        users: users.length,
        activeUsers: users.filter((u) => u.status === 'active').length,
        blockedUsers: users.filter((u) => u.status === 'blocked').length,
        paying: subs.length,
        mrrCents: subs.reduce((a, s) => a + (s.plan_id ? (price.get(s.plan_id) ?? 0) : 0), 0),
        revenueMonthCents: sum(monthTx, (t) => (t.amount_cents > 0 ? t.amount_cents : 0)),
        providerCostMonthCents: sum(monthTx, (t) => t.provider_cost_cents),
        minutesMonth: -sum(monthTx, (t) => (t.kind === 'usage_minutes' ? t.minutes : 0)),
        callsMonth: calls,
        daily: [...days.values()].sort((a, b) => (a.day < b.day ? -1 : 1)),
      };
    });

    const publicUser = ({ password_hash: _p, firebase_uid: _f, ...u }: Record<string, unknown>) => u;

    app.get('/users', async (req) => {
      const q = ((req.query as { q?: string }).q ?? '').trim().toLowerCase();
      const [users, subs, txs] = await Promise.all([
        find<{ id: number; email: string; name: string }>(db, 'users', {
          filter: (u) => !q || String(u.email).toLowerCase().includes(q) || String(u.name).toLowerCase().includes(q),
          order: [['id', 'desc']],
          limit: 500,
        }),
        find<Record<string, unknown>>(db, 'subscriptions'),
        find<{ user_id: number; kind: string; amount_cents: number; provider_cost_cents: number; minutes: number; credits: number }>(db, 'transactions'),
      ]);
      const subOf = new Map(subs.map((s) => [s.user_id as number, s]));
      const txOf = new Map<number, typeof txs>();
      for (const t of txs) txOf.set(t.user_id, [...(txOf.get(t.user_id) ?? []), t]);
      return users.map((u) => {
        const s = subOf.get(u.id);
        return {
          ...publicUser(u),
          plan_id: s?.plan_id ?? null,
          minutes_left: s?.minutes_left ?? null,
          credits_left: s?.credits_left ?? null,
          renews_at: s?.renews_at ?? null,
          sub_status: s?.status ?? null,
          economics: economicsOf(txOf.get(u.id) ?? []),
        };
      });
    });

    app.get('/users/:id', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const user = await db.get('users', id);
      if (!user) return reply.code(404).send({ error: 'Utente non trovato' });
      const s = await getSettings(db, id);
      return {
        user: publicUser(user),
        subscription: await getSubscription(db, id),
        economics: await userEconomics(db, id),
        integrations: {
          email: Boolean(s.integrations.smtpHost),
          whatsapp: Boolean(s.integrations.whatsappPhoneNumberId && s.integrations.whatsappToken),
          sip: Boolean(s.integrations.sipNumber),
          twilio: Boolean(s.integrations.twilioAccountSid),
          ownOpenaiKey: Boolean(s.integrations.openaiApiKey),
          customLlm: Boolean(s.engine.customLlmBaseUrl),
          engineMode: s.engine.mode,
        },
        price: { own: await getUserPrice(db, id), general: (await getPricing(db)).saleCentsPerMinute },
        openaiKey: { admin: keyHint(s.integrations.adminOpenaiKey), own: Boolean(s.integrations.openaiApiKey), platform: Boolean(config.openaiKey) },
        transactions: await find(db, 'transactions', { where: { user_id: id }, order: [['id', 'desc']], limit: 200 }),
        calls: (await find(db, 'calls', { where: { user_id: id }, order: [['id', 'desc']], limit: 50 })).map(({ id, direction, caller, callee, started_at, seconds, summary }) => ({
          id,
          direction,
          caller,
          callee,
          started_at,
          seconds,
          summary,
        })),
        appointments: await count(db, 'appointments', { where: { user_id: id } }),
      };
    });

    app.post('/users/:id/status', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const { status } = z.object({ status: z.enum(['active', 'blocked']) }).parse(req.body);
      if (id === req.user!.id) return reply.code(400).send({ error: 'Non puoi bloccare te stesso' });
      await db.update('users', id, { status });
      await audit(req, status === 'blocked' ? 'blocca' : 'sblocca', String(id));
      return { ok: true };
    });

    app.delete('/users/:id', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      if (id === req.user!.id) return reply.code(400).send({ error: 'Non puoi cancellare te stesso' });
      await deleteUser(db, id);
      await audit(req, 'cancella', String(id));
      return { ok: true };
    });

    app.put('/users/:id/openai-key', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      if (!(await db.get('users', id))) return reply.code(404).send({ error: 'Utente non trovato' });
      const { key } = z.object({ key: z.string().trim().max(300) }).parse(req.body);
      if (key && !/^sk-[\w-]{20,}$/.test(key)) return reply.code(400).send({ error: 'Chiave OpenAI non valida: deve iniziare con sk-' });
      await saveSettings(db, id, { integrations: { adminOpenaiKey: key } });
      await audit(req, key ? `chiave OpenAI assegnata ${keyHint(key)}` : 'chiave OpenAI rimossa', String(id));
      return { admin: keyHint(key) };
    });

    /** Prezzo al minuto per un singolo cliente (null = prezzo generale). */
    app.put('/users/:id/price', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      if (!(await db.get('users', id))) return reply.code(404).send({ error: 'Utente non trovato' });
      const { saleCentsPerMinute } = z.object({ saleCentsPerMinute: z.number().positive().max(1000).nullable() }).parse(req.body);
      await setUserPrice(db, id, saleCentsPerMinute);
      await audit(req, saleCentsPerMinute === null ? 'prezzo al minuto generale' : `prezzo al minuto ${saleCentsPerMinute} cent`, String(id));
      return { own: saleCentsPerMinute };
    });

    app.post('/users/:id/credit', async (req) => {
      const id = Number((req.params as { id: string }).id);
      const b = z.object({ minutes: z.number().default(0), credits: z.number().default(0), note: z.string().default('') }).parse(req.body);
      await adminCredit(db, id, b.minutes, b.credits, b.note);
      await audit(req, `accredito ${b.minutes} min / ${b.credits} crediti`, String(id));
      return getSubscription(db, id);
    });

    app.post('/users/:id/role', async (req) => {
      const id = Number((req.params as { id: string }).id);
      const { role } = z.object({ role: z.enum(['user', 'admin']) }).parse(req.body);
      await db.update('users', id, { role });
      await audit(req, `ruolo ${role}`, String(id));
      return { ok: true };
    });

    app.get('/pricing', async () => getPricing(db));
    app.put('/pricing', async (req) => {
      const p = z
        .object({
          providerCentsPerMinute: z.number().min(0).max(1000),
          saleCentsPerMinute: z.number().positive().max(1000),
          lowMinutes: z.number().min(0).max(10000),
          minTopupCents: z.number().int().min(50).max(100000),
        })
        .parse(req.body);
      await savePricing(db, p);
      await audit(req, `prezzi: costo ${p.providerCentsPerMinute} / vendita ${p.saleCentsPerMinute} cent al minuto`, 'pricing');
      return p;
    });

    app.get('/plans', async () => find(db, 'plans', { order: [['price_cents', 'asc']] }));
    app.put('/plans/:id', async (req) => {
      const id = (req.params as { id: string }).id;
      const p = z
        .object({
          name: z.string().min(1),
          price_cents: z.number().int().min(0),
          minutes: z.number().int().min(0),
          ai_credits: z.number().int().min(0),
          period_days: z.number().int().min(1).default(30),
          active: z.boolean().default(true),
          description: z.string().default(''),
        })
        .parse(req.body);
      await db.put('plans', id, { id, ...p, active: p.active ? 1 : 0 });
      await audit(req, 'piano', id);
      return { ok: true };
    });

    app.get('/audit', async () => {
      const [rows, users] = await Promise.all([find<{ actor_id: number }>(db, 'audit', { order: [['id', 'desc']], limit: 200 }), find<{ id: number; email: string }>(db, 'users')]);
      const email = new Map(users.map((u) => [u.id, u.email]));
      return rows.map((a) => ({ ...a, actor: email.get(a.actor_id) ?? null }));
    });
  };
