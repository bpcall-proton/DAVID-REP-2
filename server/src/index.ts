import { config } from './config.js';
import { createStore, initStore } from './store/index.js';
import { buildApp } from './buildApp.js';
import { startScheduler } from './services/scheduler.js';

const db = await createStore();
await initStore(db);
const app = await buildApp(db);
// Su Vercel i lavori programmati partono da /api/cron
if (!process.env.VERCEL) startScheduler(db);
await app.listen({ port: config.port, host: '0.0.0.0' });
