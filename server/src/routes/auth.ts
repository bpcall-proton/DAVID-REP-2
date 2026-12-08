import type { FastifyPluginAsync } from 'fastify';
import bcrypt from 'bcryptjs';
import { getAuth } from 'firebase-admin/auth';
import { z } from 'zod';
import { findOne, sqlTime, withDefaults, type DB } from '../store/index.js';
import { signToken } from '../auth.js';
import { firebaseApp, webConfig } from '../services/firebase.js';

const TRIAL_MINUTES = Number(process.env.TRIAL_MINUTES ?? 10);
const TRIAL_CREDITS = Number(process.env.TRIAL_CREDITS ?? 100);

interface UserRow {
  id: number;
  email: string;
  password_hash: string;
  status: string;
  firebase_uid: string | null;
}

/** Verifica del token Google/Firebase: sostituibile nei test. */
export type VerifyIdToken = (idToken: string) => Promise<{ uid: string; email?: string; email_verified?: boolean; name?: string }>;
const firebaseVerify: VerifyIdToken = (t) => getAuth(firebaseApp()).verifyIdToken(t);

/** Nuovo account con la prova gratuita (minuti e crediti). Il ruolo è sempre «user»: solo un admin può cambiarlo. */
async function createAccount(db: DB, u: { email: string; name: string; password_hash: string; phone_number?: string | null; firebase_uid?: string | null }) {
  const id = await db.insert('users', withDefaults('users', { ...u, role: 'user', status: 'active' }));
  await db.put('subscriptions', id, withDefaults('subscriptions', { user_id: id, minutes_left: TRIAL_MINUTES, credits_left: TRIAL_CREDITS, status: 'trial' }));
  await db.insert('transactions', withDefaults('transactions', { user_id: id, kind: 'trial', description: 'Prova gratuita', minutes: TRIAL_MINUTES, credits: TRIAL_CREDITS }));
  return id;
}

const byEmail = (db: DB, email: string) => findOne<UserRow>(db, 'users', { where: { email } });

export const authRoutes =
  (db: DB, verifyIdToken: VerifyIdToken = firebaseVerify): FastifyPluginAsync =>
  async (app) => {
    const limit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };

    /** Configurazione pubblica per il browser: se c'è, la pagina di accesso mostra «Accedi con Google». */
    app.get('/config', async () => ({ firebase: webConfig() }));

    app.post('/register', limit, async (req, reply) => {
      const body = z
        .object({ email: z.string().email(), name: z.string().min(1).max(80), password: z.string().min(8).max(200), phone: z.string().max(30).optional() })
        .parse(req.body);
      const email = body.email.trim().toLowerCase();
      if (await byEmail(db, email)) return reply.code(409).send({ error: 'Email già registrata' });
      const id = await createAccount(db, { email, name: body.name.trim(), password_hash: await bcrypt.hash(body.password, 10), phone_number: body.phone ?? null });
      return { token: await signToken(id) };
    });

    app.post('/login', limit, async (req, reply) => {
      const body = z.object({ email: z.string(), password: z.string() }).parse(req.body);
      const u = await byEmail(db, body.email.trim().toLowerCase());
      if (u && !u.password_hash) return reply.code(401).send({ error: 'Questo account usa l’accesso con Google' });
      if (!u || !(await bcrypt.compare(body.password, u.password_hash))) return reply.code(401).send({ error: 'Email o password errate' });
      if (u.status !== 'active') return reply.code(403).send({ error: 'Account bloccato: contatta l’assistenza' });
      await db.update('users', u.id, { last_login_at: sqlTime() });
      return { token: await signToken(u.id) };
    });

    /** Accesso o registrazione con Google (Firebase Authentication). */
    app.post('/google', limit, async (req, reply) => {
      const { idToken } = z.object({ idToken: z.string().min(20) }).parse(req.body);
      let t: Awaited<ReturnType<VerifyIdToken>>;
      try {
        t = await verifyIdToken(idToken);
      } catch {
        return reply.code(401).send({ error: 'Accesso con Google non valido, riprova.' });
      }
      const email = t.email?.trim().toLowerCase();
      if (!email || !t.email_verified) return reply.code(401).send({ error: 'L’account Google non ha un’email verificata.' });
      let u = await findOne<UserRow>(db, 'users', { where: { firebase_uid: t.uid } });
      if (!u) {
        u = await byEmail(db, email);
        if (u) await db.update('users', u.id, { firebase_uid: t.uid });
      }
      const id = u?.id ?? (await createAccount(db, { email, name: (t.name || email.split('@')[0]).slice(0, 80), password_hash: '', firebase_uid: t.uid }));
      if (u && u.status !== 'active') return reply.code(403).send({ error: 'Account bloccato: contatta l’assistenza' });
      await db.update('users', id, { last_login_at: sqlTime() });
      return { token: await signToken(id), created: !u };
    });
  };
