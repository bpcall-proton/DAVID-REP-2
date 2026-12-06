import type { FastifyPluginAsync } from 'fastify';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import type { DB } from '../db.js';
import { signToken } from '../auth.js';

const TRIAL_MINUTES = Number(process.env.TRIAL_MINUTES ?? 10);
const TRIAL_CREDITS = Number(process.env.TRIAL_CREDITS ?? 100);

export const authRoutes =
  (db: DB): FastifyPluginAsync =>
  async (app) => {
    const limit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

    app.post('/register', limit, async (req, reply) => {
      const body = z
        .object({ email: z.string().email(), name: z.string().min(1).max(80), password: z.string().min(8).max(200), phone: z.string().max(30).optional() })
        .parse(req.body);
      const email = body.email.trim().toLowerCase();
      if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) return reply.code(409).send({ error: 'Email già registrata' });
      const hash = await bcrypt.hash(body.password, 10);
      const r = db.prepare('INSERT INTO users (email, name, password_hash, phone_number) VALUES (?, ?, ?, ?)').run(email, body.name.trim(), hash, body.phone ?? null);
      const id = Number(r.lastInsertRowid);
      db.prepare("INSERT INTO subscriptions (user_id, minutes_left, credits_left, status) VALUES (?, ?, ?, 'trial')").run(id, TRIAL_MINUTES, TRIAL_CREDITS);
      db.prepare("INSERT INTO transactions (user_id, kind, description, minutes, credits) VALUES (?, 'trial', 'Prova gratuita', ?, ?)").run(id, TRIAL_MINUTES, TRIAL_CREDITS);
      return { token: await signToken(id) };
    });

    app.post('/login', limit, async (req, reply) => {
      const body = z.object({ email: z.string(), password: z.string() }).parse(req.body);
      const u = db.prepare('SELECT id, password_hash, status FROM users WHERE email = ?').get(body.email.trim().toLowerCase()) as
        | { id: number; password_hash: string; status: string }
        | undefined;
      if (!u || !(await bcrypt.compare(body.password, u.password_hash))) return reply.code(401).send({ error: 'Email o password errate' });
      if (u.status !== 'active') return reply.code(403).send({ error: 'Account bloccato: contatta l’assistenza' });
      db.prepare("UPDATE users SET last_login_at = datetime('now') WHERE id = ?").run(u.id);
      return { token: await signToken(u.id) };
    });
  };
