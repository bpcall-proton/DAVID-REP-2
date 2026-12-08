import Fastify from 'fastify';

const port = Number(process.env.PORT ?? 8787);

async function start() {
  const { createStore, initStore } = await import('./store/index.js');
  const { buildApp } = await import('./buildApp.js');
  const { startScheduler } = await import('./services/scheduler.js');
  const db = await createStore();
  await initStore(db);
  const app = await buildApp(db);
  // Su Vercel i lavori programmati partono da /api/cron
  if (!process.env.VERCEL) startScheduler(db);
  return app;
}

/** Se l'avvio fallisce (es. variabili Firebase errate) risponde con il motivo invece di far cadere la funzione. */
function startupFailure(err: unknown) {
  console.error('Avvio del server fallito:', err);
  const reason = (err instanceof Error ? err.message : String(err)).slice(0, 300);
  const app = Fastify({ logger: true });
  app.all('/*', async (_req, reply) => reply.code(503).send({ error: `Server non avviato: ${reason}` }));
  return app;
}

const app = await start().catch(startupFailure);
await app.listen({ port, host: '0.0.0.0' });
