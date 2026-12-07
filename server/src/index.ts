import { config } from './config.js';
import { openDb } from './db.js';
import { buildApp } from './buildApp.js';
import { startScheduler } from './services/scheduler.js';

const db = openDb();
const app = await buildApp(db);
startScheduler(db);
await app.listen({ port: config.port, host: '0.0.0.0' });
