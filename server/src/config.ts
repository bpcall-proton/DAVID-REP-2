import { randomBytes } from 'node:crypto';

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 8787),
  // Su Vercel solo /tmp è scrivibile (e non persistente): per i dati reali serve un database esterno.
  dbPath: env.DATABASE_PATH ?? (env.VERCEL ? '/tmp/david.db' : 'david.db'),
  cronSecret: env.CRON_SECRET ?? '',
  appSecret: env.APP_SECRET ?? randomBytes(32).toString('hex'),
  publicUrl: env.PUBLIC_URL ?? 'http://localhost:5173',
  adminEmail: env.ADMIN_EMAIL ?? 'admin@david.local',
  adminPassword: env.ADMIN_PASSWORD?.trim() ?? '',
  openaiKey: env.OPENAI_API_KEY ?? '',
  realtimeModel: env.REALTIME_MODEL ?? 'gpt-realtime-2.1',
  transcribeModel: env.TRANSCRIBE_MODEL ?? 'gpt-4o-mini-transcribe',
  /** direct = gpt-realtime risponde subito e usa gli strumenti; nova = Luna prepara ogni risposta; legacy = GPT-Live. */
  voiceMode: env.VOICE_MODE ?? 'direct',
  novaRealtimeModel: env.NOVA_REALTIME_MODEL ?? 'gpt-realtime-2.1',
  novaReasoningModel: env.NOVA_REASONING_MODEL ?? 'gpt-6-luna',
  novaTranscribeModel: env.NOVA_TRANSCRIBE_MODEL ?? 'gpt-4o-mini-transcribe',
  novaVoice: env.NOVA_VOICE ?? 'marin',
  /** Voce web con GPT-Live (vuoto = solo GPT Realtime); se OpenAI rifiuta la sessione Live si torna a GPT Realtime. */
  liveModel: env.LIVE_MODEL ?? 'gpt-live-1.1',
  /** Modello che ragiona e usa gli strumenti dietro GPT-Live. */
  liveBackendModel: env.LIVE_BACKEND_MODEL ?? 'gpt-6-luna',
  defaultVoice: env.REALTIME_VOICE ?? 'marin',
  searchModel: env.SEARCH_MODEL ?? 'gpt-4.1-mini',
  /** «Codex» di Sofia: i modelli *-codex sono dismessi, OpenAI indica GPT-6.2 Sol per ragionamento, codice e agenti. */
  codexModel: env.CODEX_MODEL ?? 'gpt-6.2-sol',
  codexEffort: env.CODEX_EFFORT ?? 'low',
  openaiWebhookSecret: env.OPENAI_WEBHOOK_SECRET ?? '',
  stripeKey: env.STRIPE_SECRET_KEY ?? '',
  stripeWebhookSecret: env.STRIPE_WEBHOOK_SECRET ?? '',
  demoPayments: (env.DEMO_PAYMENTS ?? (env.STRIPE_SECRET_KEY ? 'false' : 'true')) === 'true',
  firebase: {
    /** JSON del service account (anche in base64): attiva Firestore come database. */
    serviceAccount: env.FIREBASE_SERVICE_ACCOUNT_JSON?.trim() ?? '',
    /** firebaseConfig dell'app web: attiva l'accesso con Google. */
    webConfig: env.FIREBASE_WEB_CONFIG_JSON?.trim() ?? '',
    /** Prefisso dei nomi delle collezioni (test e ambienti separati nello stesso progetto). */
    prefix: env.FIRESTORE_PREFIX ?? '',
  },
  google: {
    clientId: env.GOOGLE_CLIENT_ID ?? '',
    clientSecret: env.GOOGLE_CLIENT_SECRET ?? '',
  },
  smtp: {
    host: env.SMTP_HOST ?? '',
    port: Number(env.SMTP_PORT ?? 587),
    user: env.SMTP_USER ?? '',
    pass: env.SMTP_PASS ?? '',
    from: env.SMTP_FROM ?? '',
  },
};

if (!env.APP_SECRET) {
  console.warn('[david] APP_SECRET non impostato: uso un segreto temporaneo (i login scadono al riavvio).');
}
