import Fastify from 'fastify';
import { ZodError } from 'zod';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import type { DB } from './store/index.js';
import type { VerifyIdToken } from './routes/auth.js';
import { makeAuth } from './auth.js';
import { authRoutes } from './routes/auth.js';
import { userRoutes } from './routes/user.js';
import { adminRoutes } from './routes/admin.js';
import { webhookRoutes } from './routes/webhooks.js';
import { config } from './config.js';
import { runScheduledOnce } from './services/scheduler.js';

declare module 'fastify' {
  interface FastifyRequest {
    rawBody?: string;
  }
}

export async function buildApp(db: DB, opts: { verifyIdToken?: VerifyIdToken } = {}) {
  const app = Fastify({ logger: process.env.NODE_ENV === 'test' ? false : { level: 'info' }, bodyLimit: 2 * 1024 * 1024 });
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    req.rawBody = body as string;
    try {
      done(null, body ? JSON.parse(body as string) : {});
    } catch (e) {
      done(e as Error, undefined);
    }
  });
  // Prima delle route: i plugin registrati con await ereditano solo l'handler già impostato.
  app.setErrorHandler((err: Error & { statusCode?: number; status?: number }, _req, reply) => {
    if (err instanceof ZodError) {
      const i = err.issues[0];
      return reply.code(400).send({ error: `Dato non valido${i?.path.length ? ` (${i.path.join('.')})` : ''}: ${i?.message ?? 'controlla i campi'}` });
    }
    // 401/403 di un servizio esterno (es. chiave OpenAI rifiutata) non devono far uscire l'utente da David.
    const status = err.statusCode ?? (err.status === 401 || err.status === 403 ? 502 : err.status);
    const code = status && status >= 400 && status < 600 ? status : 500;
    if (code >= 500) app.log.error(err);
    reply.code(code).send({ error: err.message || 'Errore' });
  });
  await app.register(cors, { origin: true });
  await app.register(rateLimit, { global: false });
  const auth = makeAuth(db);
  app.get('/api/health', async () => ({ ok: true }));
  app.get('/api/cron', async (req, reply) => {
    if (!config.cronSecret || req.headers.authorization !== `Bearer ${config.cronSecret}`) return reply.code(401).send({ error: 'Non autorizzato' });
    return runScheduledOnce(db);
  });
  await app.register(authRoutes(db, opts.verifyIdToken), { prefix: '/api/auth' });
  await app.register(userRoutes(db, auth), { prefix: '/api' });
  await app.register(adminRoutes(db, auth), { prefix: '/api/admin' });
  await app.register(webhookRoutes(db), { prefix: '/api/webhooks' });

  const webDist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist');
  // Su Vercel il frontend è un servizio separato
  if (!process.env.VERCEL && existsSync(webDist)) {
    const { default: fastifyStatic } = await import('@fastify/static');
    await app.register(fastifyStatic, { root: webDist });
    app.setNotFoundHandler((req, reply) => (req.url.startsWith('/api/') ? reply.code(404).send({ error: 'Non trovato' }) : reply.sendFile('index.html')));
  }
  return app;
}
