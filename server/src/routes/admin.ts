import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { DB } from '../db.js';
import { adminCredit, getSubscription, userEconomics } from '../services/billing.js';
import { getSettings } from '../services/settings.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

export const adminRoutes =
  (db: DB, auth: { requireAdmin: Guard }): FastifyPluginAsync =>
  async (app) => {
    app.addHook('preHandler', auth.requireAdmin);
    const audit = (req: FastifyRequest, action: string, target: string) =>
      db.prepare('INSERT INTO audit (actor_id, action, target) VALUES (?, ?, ?)').run(req.user!.id, action, target);

    app.get('/stats', async () => {
      const month = new Date();
      month.setUTCDate(1);
      month.setUTCHours(0, 0, 0, 0);
      const m = month.toISOString().replace('T', ' ').slice(0, 19);
      const one = <T>(sql: string, ...p: unknown[]) => db.prepare(sql).get(...p) as T;
      return {
        users: one<{ n: number }>('SELECT COUNT(*) n FROM users').n,
        activeUsers: one<{ n: number }>("SELECT COUNT(*) n FROM users WHERE status = 'active'").n,
        blockedUsers: one<{ n: number }>("SELECT COUNT(*) n FROM users WHERE status = 'blocked'").n,
        paying: one<{ n: number }>("SELECT COUNT(*) n FROM subscriptions WHERE status = 'active'").n,
        mrrCents: one<{ v: number }>("SELECT COALESCE(SUM(p.price_cents), 0) v FROM subscriptions s JOIN plans p ON p.id = s.plan_id WHERE s.status = 'active'").v,
        revenueMonthCents: one<{ v: number }>('SELECT COALESCE(SUM(amount_cents), 0) v FROM transactions WHERE amount_cents > 0 AND created_at >= ?', m).v,
        providerCostMonthCents: one<{ v: number }>('SELECT COALESCE(SUM(provider_cost_cents), 0) v FROM transactions WHERE created_at >= ?', m).v,
        minutesMonth: one<{ v: number }>("SELECT COALESCE(-SUM(minutes), 0) v FROM transactions WHERE kind = 'usage_minutes' AND created_at >= ?", m).v,
        callsMonth: one<{ n: number }>('SELECT COUNT(*) n FROM calls WHERE started_at >= ?', m).n,
        daily: db
          .prepare(
            "SELECT substr(created_at, 1, 10) day, COALESCE(SUM(CASE WHEN amount_cents > 0 THEN amount_cents END), 0) revenue_cents, COALESCE(-SUM(CASE WHEN kind = 'usage_minutes' THEN minutes END), 0) minutes FROM transactions WHERE created_at >= datetime('now', '-30 days') GROUP BY day ORDER BY day",
          )
          .all(),
      };
    });

    app.get('/users', async (req) => {
      const q = `%${((req.query as { q?: string }).q ?? '').trim()}%`;
      const users = db
        .prepare(
          `SELECT u.id, u.email, u.name, u.role, u.status, u.phone_number, u.created_at, u.last_login_at,
            s.plan_id, s.minutes_left, s.credits_left, s.renews_at, s.status AS sub_status
          FROM users u LEFT JOIN subscriptions s ON s.user_id = u.id
          WHERE u.email LIKE ? OR u.name LIKE ? ORDER BY u.id DESC LIMIT 500`,
        )
        .all(q, q) as Array<{ id: number }>;
      return users.map((u) => ({ ...u, economics: userEconomics(db, u.id) }));
    });

    app.get('/users/:id', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const user = db.prepare('SELECT id, email, name, role, status, phone_number, created_at, last_login_at FROM users WHERE id = ?').get(id);
      if (!user) return reply.code(404).send({ error: 'Utente non trovato' });
      const s = getSettings(db, id);
      return {
        user,
        subscription: getSubscription(db, id),
        economics: userEconomics(db, id),
        integrations: {
          email: Boolean(s.integrations.smtpHost),
          whatsapp: Boolean(s.integrations.whatsappPhoneNumberId && s.integrations.whatsappToken),
          sip: Boolean(s.integrations.sipNumber),
          twilio: Boolean(s.integrations.twilioAccountSid),
          ownOpenaiKey: Boolean(s.integrations.openaiApiKey),
          customLlm: Boolean(s.engine.customLlmBaseUrl),
          engineMode: s.engine.mode,
        },
        transactions: db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 200').all(id),
        calls: db.prepare('SELECT id, direction, caller, callee, started_at, seconds, summary FROM calls WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(id),
        appointments: (db.prepare('SELECT COUNT(*) n FROM appointments WHERE user_id = ?').get(id) as { n: number }).n,
      };
    });

    app.post('/users/:id/status', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      const { status } = z.object({ status: z.enum(['active', 'blocked']) }).parse(req.body);
      if (id === req.user!.id) return reply.code(400).send({ error: 'Non puoi bloccare te stesso' });
      db.prepare('UPDATE users SET status = ? WHERE id = ?').run(status, id);
      audit(req, status === 'blocked' ? 'blocca' : 'sblocca', String(id));
      return { ok: true };
    });

    app.delete('/users/:id', async (req, reply) => {
      const id = Number((req.params as { id: string }).id);
      if (id === req.user!.id) return reply.code(400).send({ error: 'Non puoi cancellare te stesso' });
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
      audit(req, 'cancella', String(id));
      return { ok: true };
    });

    app.post('/users/:id/credit', async (req) => {
      const id = Number((req.params as { id: string }).id);
      const b = z.object({ minutes: z.number().default(0), credits: z.number().default(0), note: z.string().default('') }).parse(req.body);
      adminCredit(db, id, b.minutes, b.credits, b.note);
      audit(req, `accredito ${b.minutes} min / ${b.credits} crediti`, String(id));
      return getSubscription(db, id);
    });

    app.post('/users/:id/role', async (req) => {
      const id = Number((req.params as { id: string }).id);
      const { role } = z.object({ role: z.enum(['user', 'admin']) }).parse(req.body);
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, id);
      audit(req, `ruolo ${role}`, String(id));
      return { ok: true };
    });

    app.get('/plans', async () => db.prepare('SELECT * FROM plans ORDER BY price_cents').all());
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
      db.prepare(
        `INSERT INTO plans (id, name, price_cents, minutes, ai_credits, period_days, active, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, price_cents = excluded.price_cents, minutes = excluded.minutes,
         ai_credits = excluded.ai_credits, period_days = excluded.period_days, active = excluded.active, description = excluded.description`,
      ).run(id, p.name, p.price_cents, p.minutes, p.ai_credits, p.period_days, p.active ? 1 : 0, p.description);
      audit(req, 'piano', id);
      return { ok: true };
    });

    app.get('/audit', async () =>
      db.prepare('SELECT a.*, u.email actor FROM audit a LEFT JOIN users u ON u.id = a.actor_id ORDER BY a.id DESC LIMIT 200').all(),
    );
  };
