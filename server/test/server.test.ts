import { beforeAll, describe, expect, it } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.APP_SECRET = 'test-secret';
process.env.ADMIN_EMAIL = 'admin@test.it';
process.env.ADMIN_PASSWORD = 'admin-password ';
process.env.DEMO_PAYMENTS = 'true';

const { openDb } = await import('../src/db.js');
const { buildApp } = await import('../src/app.js');
const { activatePlan, applyPack, consumeMinutes, consumeCredits, getSubscription } = await import('../src/services/billing.js');
const { saveSettings, getSettings, getPublicSettings, MASK } = await import('../src/services/settings.js');
const { freeSlots, createAppointment, zonedToUtc } = await import('../src/services/agenda.js');
const { toolsFor, buildInstructions } = await import('../src/services/assistant.js');
const { sipNumber } = await import('../src/services/phone.js');

const db = openDb(':memory:');
let app: Awaited<ReturnType<typeof buildApp>>;

async function login(email: string, password: string) {
  const r = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  return r.json().token as string;
}

beforeAll(async () => {
  app = await buildApp(db);
});

describe('fatturazione', () => {
  it('attiva un piano una sola volta per lo stesso pagamento e scala i minuti', () => {
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('a@a.it', 'A', 'x')").run().lastInsertRowid);
    expect(activatePlan(db, u, 'pro', 'cs_1')).toBe(true);
    expect(activatePlan(db, u, 'pro', 'cs_1')).toBe(false);
    expect(getSubscription(db, u).minutes_left).toBe(300);
    applyPack(db, u, 'min30', 'cs_2');
    expect(getSubscription(db, u).minutes_left).toBe(330);
    // 90 secondi = 1,5 minuti: 330 - 1,5 = 328,5
    expect(consumeMinutes(db, u, 90, 'telefono').minutes_left).toBe(328.5);
    expect(consumeCredits(db, u, 10, 'test')).toBe(true);
    expect(getSubscription(db, u).credits_left).toBe(2990);
    expect(consumeCredits(db, u, 999999, 'troppo')).toBe(false);
  });
});

describe('impostazioni', () => {
  it('cifra i segreti, li maschera in lettura e non li sovrascrive con la maschera', () => {
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('b@b.it', 'B', 'x')").run().lastInsertRowid);
    saveSettings(db, u, { integrations: { smtpPass: 'segreto' }, engine: { mode: 'pro' } });
    const raw = (db.prepare('SELECT data FROM settings WHERE user_id = ?').get(u) as { data: string }).data;
    expect(raw).not.toContain('segreto');
    expect(getPublicSettings(db, u).integrations.smtpPass).toBe(MASK);
    saveSettings(db, u, { integrations: { smtpPass: MASK } });
    expect(getSettings(db, u).integrations.smtpPass).toBe('segreto');
    expect(getSettings(db, u).engine.mode).toBe('pro');
  });

  it('il compito delegato esiste solo in Modalità Pro', () => {
    const s = getSettings(db, 1);
    expect(toolsFor('web', s).some((t) => t.name === 'delegate_task')).toBe(false);
    expect(toolsFor('web', { ...s, engine: { ...s.engine, mode: 'pro' } }).some((t) => t.name === 'delegate_task')).toBe(true);
    expect(toolsFor('telefono', s).some((t) => t.name === 'end_call')).toBe(true);
    expect(buildInstructions('telefono', s)).toContain('assistente virtuale');
  });
});

describe('agenda', () => {
  it('converte l’ora di Roma in UTC (ora solare e legale)', () => {
    expect(zonedToUtc('2027-01-15', '09:00', 'Europe/Rome').toISOString()).toBe('2027-01-15T08:00:00.000Z');
    expect(zonedToUtc('2027-07-15', '09:00', 'Europe/Rome').toISOString()).toBe('2027-07-15T07:00:00.000Z');
  });

  it('rifiuta appuntamenti sovrapposti e calcola gli orari liberi', () => {
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('c@c.it', 'C', 'x')").run().lastInsertRowid);
    expect(createAppointment(db, u, { title: 'Rossi', starts_at: '2027-01-15T09:00:00+01:00', duration_minutes: 60 }).ok).toBe(true);
    expect(createAppointment(db, u, { title: 'Bianchi', starts_at: '2027-01-15T09:30:00+01:00' }).ok).toBe(false);
    const slots = freeSlots(db, u, '2027-01-15', 30, '09:00', '11:00', 'Europe/Rome', new Date('2027-01-01'));
    // 09:00-11:00 = 4 slot da 30 min, 09:00 e 09:30 occupati → restano 10:00 e 10:30
    expect(slots).toEqual(['2027-01-15T09:00:00.000Z', '2027-01-15T09:30:00.000Z']);
  });
});

describe('telefono', () => {
  it('estrae il numero dagli header SIP', () => {
    expect(sipNumber('<sip:+390212345678@sip.api.openai.com>;tag=abc')).toBe('390212345678');
  });
});

describe('API', () => {
  it('registrazione, pagina servizio, acquisto demo e admin', async () => {
    const reg = await app.inject({ method: 'POST', url: '/api/auth/register', payload: { email: 'cliente@test.it', name: 'Cliente', password: 'password123' } });
    expect(reg.statusCode).toBe(200);
    const token = reg.json().token as string;
    const h = { authorization: `Bearer ${token}` };
    const svc = await app.inject({ url: '/api/service', headers: h });
    expect(svc.json().subscription.status).toBe('trial');
    expect((await app.inject({ method: 'POST', url: '/api/service/checkout', headers: h, payload: { type: 'plan', id: 'start' } })).json().ok).toBe(true);
    // 10 minuti di prova + 60 del piano Start = 70
    expect((await app.inject({ url: '/api/service', headers: h })).json().subscription.minutes_left).toBe(70);
    expect((await app.inject({ url: '/api/admin/stats', headers: h })).statusCode).toBe(403);

    const admin = { authorization: `Bearer ${await login('admin@test.it', 'admin-password')}` };
    const stats = (await app.inject({ url: '/api/admin/stats', headers: admin })).json();
    expect(stats.revenueMonthCents).toBeGreaterThanOrEqual(1900);
    const users = (await app.inject({ url: '/api/admin/users?q=cliente', headers: admin })).json();
    const id = users[0].id;
    expect((await app.inject({ method: 'POST', url: `/api/admin/users/${id}/status`, headers: admin, payload: { status: 'blocked' } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/me', headers: h })).statusCode).toBe(403);
    expect((await app.inject({ method: 'DELETE', url: `/api/admin/users/${id}`, headers: admin })).statusCode).toBe(200);
    expect((await app.inject({ url: '/api/me', headers: h })).statusCode).toBe(401);
  });
});
