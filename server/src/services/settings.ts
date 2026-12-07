import type { DB } from '../db.js';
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
  };
  integrations: {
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
  };
}

export const SECRET_FIELDS = [
  'engine.customLlmApiKey',
  'integrations.openaiApiKey',
  'integrations.smtpPass',
  'integrations.imapPass',
  'integrations.googleRefreshToken',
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
    personality: 'Cordiale, professionale, sintetica. Dai del lei ai clienti e del tu al titolare.',
    phoneGreeting: 'Buongiorno, sono Sofia, l’assistente virtuale. Come posso aiutarla?',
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
  },
  integrations: {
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

function readRaw(db: DB, userId: number): UserSettings {
  const row = db.prepare('SELECT data FROM settings WHERE user_id = ?').get(userId) as { data: string } | undefined;
  return renameAssistant(merge(defaultSettings(), row ? JSON.parse(row.data) : {}));
}

/** L'assistente si chiamava David come il programma: chi non l'aveva rinominato passa a Sofia. */
function renameAssistant(s: UserSettings): UserSettings {
  const p = s.profile;
  if (p.assistantName === 'David') p.assistantName = 'Sofia';
  if (p.wakeWord.toLowerCase() === 'david') p.wakeWord = 'sofia';
  if (p.phoneGreeting === 'Buongiorno, sono l’assistente virtuale. Come posso aiutarla?') p.phoneGreeting = defaultSettings().profile.phoneGreeting;
  return s;
}

export function getSettings(db: DB, userId: number): UserSettings {
  const s = readRaw(db, userId) as unknown as Obj;
  for (const f of SECRET_FIELDS) {
    const v = getPath(s, f);
    if (typeof v === 'string' && v) setPath(s, f, decrypt(v));
  }
  return s as unknown as UserSettings;
}

export function getPublicSettings(db: DB, userId: number) {
  const s = getSettings(db, userId) as unknown as Obj;
  for (const f of SECRET_FIELDS) {
    const v = getPath(s, f);
    if (v) setPath(s, f, MASK);
  }
  return s as unknown as UserSettings;
}

export function saveSettings(db: DB, userId: number, patch: unknown): UserSettings {
  const current = readRaw(db, userId) as unknown as Obj;
  const next = merge(current as unknown as UserSettings, patch) as unknown as Obj;
  for (const f of SECRET_FIELDS) {
    const v = getPath(next, f);
    if (v === MASK) setPath(next, f, getPath(current, f));
    else if (typeof v === 'string' && v && !v.startsWith('enc:')) setPath(next, f, encrypt(v.trim()));
  }
  db.prepare('INSERT INTO settings (user_id, data) VALUES (?, ?) ON CONFLICT(user_id) DO UPDATE SET data = excluded.data').run(
    userId,
    JSON.stringify(next),
  );
  return getPublicSettings(db, userId);
}

export function allUserSettings(db: DB): Array<{ userId: number; settings: UserSettings }> {
  const rows = db.prepare("SELECT s.user_id FROM settings s JOIN users u ON u.id = s.user_id WHERE u.status = 'active'").all() as Array<{ user_id: number }>;
  return rows.map((r) => ({ userId: r.user_id, settings: getSettings(db, r.user_id) }));
}
