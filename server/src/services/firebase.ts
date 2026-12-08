import { cert, getApps, initializeApp, type App } from 'firebase-admin/app';
import { config } from '../config.js';

export interface FirebaseWebConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  [k: string]: string;
}

const parseJson = <T>(raw: string): T | null => {
  if (!raw) return null;
  try {
    return JSON.parse(raw.startsWith('{') ? raw : Buffer.from(raw, 'base64').toString('utf8')) as T;
  } catch {
    throw new Error('Configurazione Firebase non valida: deve essere il JSON copiato dalla console Firebase.');
  }
};

/** Accetta JSON puro o l'oggetto copiato dalla console (`apiKey: "..."`, anche senza graffe né virgolette sulle chiavi). */
export function webConfig(): FirebaseWebConfig | null {
  const text = config.firebase.webConfig;
  if (!text) return null;
  const raw = text.includes('{') ? text.replace(/^[^{]*/, '').replace(/[^}]*$/, '') : `{${text.replace(/;\s*$/, '')}}`;
  try {
    const c = JSON.parse(raw.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)\s*:/g, '$1"$2":').replace(/'/g, '"').replace(/,\s*}/g, '}')) as FirebaseWebConfig;
    return c.apiKey && c.projectId ? c : null;
  } catch {
    return null;
  }
}

export function firebaseApp(): App {
  const existing = getApps()[0];
  if (existing) return existing;
  const sa = parseJson<{ project_id: string; client_email: string; private_key: string }>(config.firebase.serviceAccount);
  const projectId = sa?.project_id || webConfig()?.projectId || process.env.GCLOUD_PROJECT || 'demo-david';
  return initializeApp(sa ? { credential: cert({ projectId: sa.project_id, clientEmail: sa.client_email, privateKey: sa.private_key }), projectId } : { projectId });
}
