import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

process.env.NODE_ENV = 'test';
process.env.APP_SECRET = 'test-secret';
process.env.ADMIN_EMAIL = 'admin@test.it';
process.env.ADMIN_PASSWORD = 'admin-password ';
process.env.DEMO_PAYMENTS = 'true';
process.env.GOOGLE_CLIENT_ID = 'gid';
process.env.GOOGLE_CLIENT_SECRET = 'gsecret';

const { openDb, renameToSofia } = await import('../src/db.js');
const { buildApp } = await import('../src/buildApp.js');
const { activatePlan, applyPack, consumeMinutes, consumeCredits, getSubscription } = await import('../src/services/billing.js');
const { saveSettings, getSettings, getPublicSettings, MASK } = await import('../src/services/settings.js');
const { freeSlots, createAppointment, zonedToUtc } = await import('../src/services/agenda.js');
const { toolsFor, buildInstructions } = await import('../src/services/assistant.js');
const { sipNumber } = await import('../src/services/phone.js');
const { isDuplicate, parseLearned, addMemory, ownerKnowledge } = await import('../src/services/memory.js');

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

describe('agenda, Google Calendar, WhatsApp e posta', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('crea con ora di fine, rifiuta le sovrapposizioni salvo force', () => {
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('cal@a.it', 'C', 'x')").run().lastInsertRowid);
    const a = createAppointment(db, u, { title: 'A', starts_at: '2030-01-10T09:00:00Z', ends_at: '2030-01-10T10:30:00Z' });
    expect(a.ok && a.appointment.ends_at).toBe('2030-01-10T10:30:00.000Z');
    expect(createAppointment(db, u, { title: 'B', starts_at: '2030-01-10T10:00:00Z' }).ok).toBe(false);
    expect(createAppointment(db, u, { title: 'B', starts_at: '2030-01-10T10:00:00Z', force: true }).ok).toBe(true);
  });

  it('sincronizza in due direzioni con Google Calendar', async () => {
    const { syncCalendar } = await import('../src/services/google.js');
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('g@a.it', 'G', 'x')").run().lastInsertRowid);
    saveSettings(db, u, { integrations: { googleRefreshToken: 'refresh' } });
    const now = new Date('2030-03-01T08:00:00Z');
    createAppointment(db, u, { title: 'Locale', starts_at: '2030-03-02T09:00:00Z' });
    db.prepare("INSERT INTO appointments (user_id, title, starts_at, ends_at, google_event_id) VALUES (?, 'Vecchio', '2030-03-03T09:00:00Z', '2030-03-03T10:00:00Z', 'gone')").run(u);
    const calls: Array<{ url: string; method: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        calls.push({ url, method: init?.method ?? 'GET' });
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
        if (url.includes('oauth2')) return json({ access_token: 'tok' });
        if (init?.method === 'POST') return json({ id: 'new-from-david' });
        return json({
          items: [
            { id: 'ev1', summary: 'Dentista', start: { dateTime: '2030-03-05T14:00:00+01:00' }, end: { dateTime: '2030-03-05T15:00:00+01:00' } },
            { id: 'ev2', summary: 'Ferie', start: { date: '2030-03-10' }, end: { date: '2030-03-11' } },
            { id: 'ev3', status: 'cancelled' },
          ],
        });
      }),
    );
    const r = await syncCalendar(db, u, now);
    expect(r).toMatchObject({ imported: 2, removed: 1, exported: 1 });
    const rows = db.prepare('SELECT title, starts_at, all_day, google_event_id FROM appointments WHERE user_id = ? ORDER BY starts_at').all(u) as any[];
    expect(rows.map((x) => x.title)).toEqual(['Locale', 'Dentista', 'Ferie']);
    expect(rows[0].google_event_id).toBe('new-from-david');
    expect(rows[1].starts_at).toBe('2030-03-05T13:00:00.000Z');
    expect(rows[2].all_day).toBe(1);
    expect(calls.some((c) => c.method === 'POST' && c.url.includes('/calendars/primary/events'))).toBe(true);
  });

  it('raggruppa le chat WhatsApp per numero e le segna lette', async () => {
    const { listChats, chatMessages } = await import('../src/services/whatsapp.js');
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('w@a.it', 'W', 'x')").run().lastInsertRowid);
    const ins = db.prepare("INSERT INTO messages (user_id, channel, direction, counterpart, subject, body, status) VALUES (?, 'whatsapp', ?, ?, ?, ?, ?)");
    ins.run(u, 'in', '393331112222', 'Mario', 'Ciao', 'received');
    ins.run(u, 'out', '393331112222', null, 'Buongiorno Mario', 'sent');
    ins.run(u, 'in', '393334445555', null, 'Info?', 'received');
    const chats = listChats(db, u);
    expect(chats).toHaveLength(2);
    const mario = chats.find((c) => c.phone === '393331112222')!;
    expect(mario).toMatchObject({ name: 'Mario', unread: 1, total: 2, last_body: 'Buongiorno Mario' });
    expect(chatMessages(db, u, '+39 333 111 2222')).toHaveLength(2);
    expect(listChats(db, u).find((c) => c.phone === '393331112222')!.unread).toBe(0);
  });

  it('elenca e cerca la posta sincronizzata', async () => {
    const { listEmails, imapConfig } = await import('../src/services/mailbox.js');
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('m@a.it', 'M', 'x')").run().lastInsertRowid);
    const ins = db.prepare("INSERT INTO emails (user_id, folder, message_id, from_addr, subject, date, snippet) VALUES (?, 'inbox', ?, ?, ?, ?, ?)");
    ins.run(u, '<1@x>', 'anna@studio.it', 'Preventivo', '2030-01-01T10:00:00Z', 'Allego il preventivo');
    ins.run(u, '<2@x>', 'luca@x.it', 'Riunione', '2030-01-02T10:00:00Z', 'Ci vediamo');
    expect((listEmails(db, u, 'inbox') as any[]).map((e) => e.subject)).toEqual(['Riunione', 'Preventivo']);
    expect(listEmails(db, u, 'inbox', 'anna')).toHaveLength(1);
    saveSettings(db, u, { integrations: { smtpHost: 'smtp.studio.it', smtpUser: 'me@studio.it', smtpPass: 'pw' } });
    expect(imapConfig(getSettings(db, u))).toMatchObject({ host: 'imap.studio.it', port: 993, user: 'me@studio.it' });
  });
});

describe('Sofia: nome e memoria', () => {

  it('chi aveva ancora David passa a Sofia, nome e parola di attivazione', () => {
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('sofia@a.it', 'S', 'x')").run().lastInsertRowid);
    db.prepare('INSERT INTO settings (user_id, data) VALUES (?, ?)').run(u, JSON.stringify({ profile: { assistantName: 'David', wakeWord: 'david' } }));
    renameToSofia(db);
    const s = getSettings(db, u);
    expect(s.profile.assistantName).toBe('Sofia');
    expect(s.profile.wakeWord).toBe('sofia');
    expect(buildInstructions('web', s)).toContain('sei una donna');
    saveSettings(db, u, { profile: { wakeWord: 'david' } });
    expect(getSettings(db, u).profile.wakeWord).toBe('david');
    s.automations.learnHabits = false;
    expect(buildInstructions('web', s)).not.toContain('senza chiederlo');
  });

  it('impara senza duplicati e usa la memoria solo nella conversazione personale', () => {
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('mem@a.it', 'M', 'x')").run().lastInsertRowid);
    const learned = parseLearned(
      '{"memorie":[{"tipo":"preferenza","testo":"Il titolare preferisce gli appuntamenti al mattino"},{"tipo":"sconosciuto","testo":"x"}],"consigli":[{"testo":"Bloccare la pausa pranzo in agenda"}]}',
    );
    expect(learned).toEqual([
      { kind: 'preferenza', content: 'Il titolare preferisce gli appuntamenti al mattino' },
      { kind: 'consiglio', content: 'Bloccare la pausa pranzo in agenda' },
    ]);
    expect(parseLearned('non json')).toEqual([]);
    for (const l of learned) expect(addMemory(db, u, l.content, l.kind, 'automatica')).toBe(true);
    expect(addMemory(db, u, 'il titolare preferisce appuntamenti al mattino')).toBe(false);
    expect(isDuplicate('Il figlio si chiama Marco', ['Il titolare preferisce il caffè amaro'])).toBe(false);
    expect(isDuplicate('Il titolare preferisce il caffè amaro con latte di soia la mattina', ['Il titolare preferisce il caffè amaro'])).toBe(false);
    const k = ownerKnowledge(db, u);
    expect(k).toContain('[preferenza] Il titolare preferisce gli appuntamenti al mattino');
    expect(k).toContain('Bloccare la pausa pranzo');
  });
});

describe('backup su Google Drive', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('esporta e ripristina i dati personali senza segreti', async () => {
    const { exportUserData, importUserData } = await import('../src/services/drive.js');
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('drive1@a.it', 'D', 'x')").run().lastInsertRowid);
    saveSettings(db, u, { engine: { customLlmApiKey: 'chiave-segreta' }, profile: { ownerName: 'Michele' } });
    createAppointment(db, u, { title: 'Commercialista', starts_at: '2031-01-10T09:00:00Z' });
    addMemory(db, u, 'Preferisce gli appuntamenti al mattino', 'preferenza');
    const backup = exportUserData(db, u);
    expect(JSON.stringify(backup)).not.toContain('chiave-segreta');
    expect(backup.tables.appointments[0]).not.toHaveProperty('user_id');

    db.prepare('DELETE FROM appointments WHERE user_id = ?').run(u);
    db.prepare('DELETE FROM memories WHERE user_id = ?').run(u);
    saveSettings(db, u, { profile: { ownerName: '' } });
    const r = importUserData(db, u, JSON.parse(JSON.stringify(backup)));
    expect(r).toMatchObject({ appointments: 1, memories: 1 });
    expect(getSettings(db, u).profile.ownerName).toBe('Michele');
    expect(getSettings(db, u).engine.customLlmApiKey).toBe('chiave-segreta');
    expect(() => importUserData(db, u, { foo: 1 } as never)).toThrow();
  });

  it('carica il backup nella cartella David e tiene solo gli ultimi 14', async () => {
    const { backupNow, KEEP_BACKUPS } = await import('../src/services/drive.js');
    const u = Number(db.prepare("INSERT INTO users (email, name, password_hash) VALUES ('drive2@a.it', 'D', 'x')").run().lastInsertRowid);
    saveSettings(db, u, { integrations: { driveRefreshToken: 'refresh' } });
    const calls: Array<{ url: string; method: string; body?: string }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        const method = init?.method ?? 'GET';
        calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : undefined });
        const json = (b: unknown) => new Response(JSON.stringify(b), { status: 200 });
        if (url.includes('oauth2')) return json({ access_token: 'tok' });
        if (url.includes('/upload/')) return json({ id: 'b-new', name: 'david-backup.json', createdTime: '2031-01-01T00:00:00Z' });
        if (method === 'POST') return json({ id: 'folder1' });
        if (method === 'DELETE') return new Response(null, { status: 204 });
        return json({ files: Array.from({ length: KEEP_BACKUPS + 2 }, (_, i) => ({ id: `b${i}`, name: `b${i}`, createdTime: '' })) });
      }),
    );
    const f = await backupNow(db, u, new Date('2031-01-01T00:00:00Z'));
    expect(f.id).toBe('b-new');
    const upload = calls.find((c) => c.url.includes('/upload/'))!;
    expect(upload.body).toContain('"parents":["folder1"]');
    expect(calls.filter((c) => c.method === 'DELETE').map((c) => c.url.split('/').pop())).toEqual(['b14', 'b15']);
    expect(getSettings(db, u).integrations).toMatchObject({ driveFolderId: 'folder1', driveLastBackup: '2031-01-01T00:00:00.000Z' });
  });
});
