import { find, type DB } from '../store/index.js';
import { decrypt, encrypt } from '../crypto.js';

export type EngineMode = 'veloce' | 'pro';

export interface UserSettings {
  profile: {
    assistantName: string;
    wakeWord: string;
    ownerName: string;
    ownerPhone: string;
    language: string;
    timezone: string;
    personality: string;
    phoneGreeting: string;
    companyName: string;
    /** Ruolo e compiti assegnati dal titolare (es. reception di un ristorante): Sofia li segue sopra le regole generali. */
    role: string;
    workStart: string;
    workEnd: string;
    vipContacts: string[];
    confirmBeforeSend: boolean;
    avatarUrl: string;
    avatarStyle: 'ologramma' | '3d';
  };
  engine: {
    mode: EngineMode;
    voice: string;
    customVoiceId: string;
    customLlmBaseUrl: string;
    customLlmModel: string;
    customLlmApiKey: string;
    codexEnabled: boolean;
    codexModel: string;
    codexApiKey: string;
    brain: 'codex' | 'luna' | 'custom';
  };
  integrations: {
    /** Chiave OpenAI assegnata dall'admin: ha la precedenza e il cliente non può cambiarla. */
    adminOpenaiKey: string;
    openaiApiKey: string;
    smtpHost: string;
    smtpPort: number;
    smtpUser: string;
    smtpPass: string;
    smtpFrom: string;
    imapHost: string;
    imapPort: number;
    imapUser: string;
    imapPass: string;
    googleEmail: string;
    googleRefreshToken: string;
    googleCalendarId: string;
    googleLastSync: string;
    driveEmail: string;
    driveRefreshToken: string;
    driveFolderId: string;
    driveLastBackup: string;
    mailLastSync: string;
    whatsappPhoneNumberId: string;
    whatsappToken: string;
    sipNumber: string;
    twilioAccountSid: string;
    twilioAuthToken: string;
    twilioFromNumber: string;
  };
  automations: {
    reminderEmail: boolean;
    reminderWhatsapp: boolean;
    reminder24h: boolean;
    reminder1h: boolean;
    dailyBriefing: boolean;
    whatsappAutoReply: boolean;
    callSummaryEmail: boolean;
    learnHabits: boolean;
    proactiveTips: boolean;
    driveAutoBackup: boolean;
  };
}

export const SECRET_FIELDS = [
  'engine.customLlmApiKey',
  'engine.codexApiKey',
  'integrations.adminOpenaiKey',
  'integrations.openaiApiKey',
  'integrations.smtpPass',
  'integrations.imapPass',
  'integrations.googleRefreshToken',
  'integrations.driveRefreshToken',
  'integrations.whatsappToken',
  'integrations.twilioAuthToken',
] as const;

export const MASK = '••••••••';

export const defaultSettings = (): UserSettings => ({
  profile: {
    assistantName: 'Sofia',
    wakeWord: 'sofia',
    ownerName: '',
    ownerPhone: '',
    language: 'it',
    timezone: 'Europe/Rome',
    personality: 'Calda, espressiva e solare, con una punta di ironia: scherza volentieri col titolare, resta professionale con i clienti. Dai del lei ai clienti e del tu al titolare.',
    phoneGreeting: '',
    companyName: '',
    role: '',
    workStart: '09:00',
    workEnd: '18:00',
    vipContacts: [],
    confirmBeforeSend: true,
    avatarUrl: '',
    avatarStyle: 'ologramma',
  },
  engine: {
    mode: 'veloce',
    voice: 'marin',
    customVoiceId: '',
    customLlmBaseUrl: '',
    customLlmModel: '',
    customLlmApiKey: '',
    codexEnabled: false,
    codexModel: '',
    codexApiKey: '',
    brain: 'codex',
  },
  integrations: {
    adminOpenaiKey: '',
    openaiApiKey: '',
    smtpHost: '',
    smtpPort: 587,
    smtpUser: '',
    smtpPass: '',
    smtpFrom: '',
    imapHost: '',
    imapPort: 993,
    imapUser: '',
    imapPass: '',
    googleEmail: '',
    googleRefreshToken: '',
    googleCalendarId: 'primary',
    googleLastSync: '',
    driveEmail: '',
    driveRefreshToken: '',
    driveFolderId: '',
    driveLastBackup: '',
    mailLastSync: '',
    whatsappPhoneNumberId: '',
    whatsappToken: '',
    sipNumber: '',
    twilioAccountSid: '',
    twilioAuthToken: '',
    twilioFromNumber: '',
  },
  automations: {
    reminderEmail: true,
    reminderWhatsapp: false,
    reminder24h: true,
    reminder1h: true,
    dailyBriefing: false,
    whatsappAutoReply: false,
    callSummaryEmail: true,
    learnHabits: true,
    proactiveTips: true,
    driveAutoBackup: true,
  },
});

type Obj = Record<string, unknown>;

function merge<T>(base: T, patch: unknown): T {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return base;
  const out = { ...(base as Obj) };
  for (const [k, v] of Object.entries(patch as Obj)) {
    if (!(k in out)) continue;
    const cur = out[k];
    if (cur && typeof cur === 'object' && !Array.isArray(cur)) out[k] = merge(cur, v);
    else if (Array.isArray(cur) ? Array.isArray(v) : typeof v === typeof cur) out[k] = v;
  }
  return out as T;
}

function getPath(o: Obj, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, k) => (acc as Obj)?.[k], o);
}

function setPath(o: Obj, path: string, value: unknown) {
  const keys = path.split('.');
  const last = keys.pop()!;
  const target = keys.reduce<Obj>((acc, k) => acc[k] as Obj, o);
  target[last] = value;
}

/** Impostazioni precedenti al cervello: chi in Pro usava già il proprio LLM continua a usarlo. */
export function withBrain(e: Partial<UserSettings['engine']> | undefined) {
  if (e && !e.brain) e.brain = e.mode === 'pro' && e.customLlmBaseUrl && e.customLlmModel ? 'custom' : 'codex';
  return e;
}

async function readRaw(db: DB, userId: number): Promise<UserSettings> {
  const row = (await db.get('settings', userId)) as { data: string } | undefined;
  const saved = row ? JSON.parse(row.data) : {};
  withBrain(saved.engine);
  return merge(defaultSettings(), saved);
}

export async function getSettings(db: DB, userId: number): Promise<UserSettings> {
  const s = (await readRaw(db, userId)) as unknown as Obj;
  for (const f of SECRET_FIELDS) {
    const v = getPath(s, f);
    if (typeof v === 'string' && v) setPath(s, f, decrypt(v));
  }
  return s as unknown as UserSettings;
}

export async function getPublicSettings(db: DB, userId: number) {
  const s = (await getSettings(db, userId)) as unknown as Obj;
  for (const f of SECRET_FIELDS) {
    const v = getPath(s, f);
    if (v) setPath(s, f, MASK);
  }
  return s as unknown as UserSettings;
}

export async function saveSettings(db: DB, userId: number, patch: unknown): Promise<UserSettings> {
  const current = (await readRaw(db, userId)) as unknown as Obj;
  const next = merge(current as unknown as UserSettings, patch) as unknown as Obj;
  for (const f of SECRET_FIELDS) {
    const v = getPath(next, f);
    if (v === MASK) setPath(next, f, getPath(current, f));
    else if (typeof v === 'string' && v && !v.startsWith('enc:')) setPath(next, f, encrypt(v.trim()));
  }
  await db.put('settings', userId, { user_id: userId, data: JSON.stringify(next) });
  return getPublicSettings(db, userId);
}

/** Utenti attivi (id ed email), per i lavori programmati. */
export const activeUsers = (db: DB) => find<{ id: number; email: string; phone_number: string | null }>(db, 'users', { where: { status: 'active' } });

export async function allUserSettings(db: DB): Promise<Array<{ userId: number; settings: UserSettings }>> {
  const out: Array<{ userId: number; settings: UserSettings }> = [];
  for (const u of await activeUsers(db)) if (await db.get('settings', u.id)) out.push({ userId: u.id, settings: await getSettings(db, u.id) });
  return out;
}
