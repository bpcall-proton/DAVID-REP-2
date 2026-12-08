import { api, isNative } from './api';

interface AuthConfig {
  firebase: Record<string, string> | null;
}

let cached: Promise<AuthConfig> | null = null;
/** Il server dice se l'accesso con Google è attivo (configurazione web di Firebase). */
export const authConfig = () => (cached ??= api<AuthConfig>('/auth/config').catch(() => ({ firebase: null })));

/** Nelle app Android/iOS il popup di Google non è disponibile: lì si usa email e password. */
export const googleSupported = !isNative;

/** Accesso con Google tramite Firebase: restituisce il token di David. */
export async function signInWithGoogle(): Promise<string> {
  const { firebase } = await authConfig();
  if (!firebase) throw new Error('Accesso con Google non attivo.');
  const [{ initializeApp, getApps }, { getAuth, GoogleAuthProvider, signInWithPopup, signOut }] = await Promise.all([import('firebase/app'), import('firebase/auth')]);
  const app = getApps()[0] ?? initializeApp(firebase);
  const auth = getAuth(app);
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await signInWithPopup(auth, provider);
    const idToken = await cred.user.getIdToken();
    const r = await api<{ token: string }>('/auth/google', { body: { idToken } });
    return r.token;
  } catch (e) {
    const code = (e as { code?: string }).code ?? '';
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') throw new Error('Accesso con Google annullato.');
    if (code === 'auth/popup-blocked') throw new Error('Il browser ha bloccato la finestra di Google: consenti i popup e riprova.');
    if (code === 'auth/unauthorized-domain') throw new Error('Questo indirizzo non è autorizzato in Firebase (Authentication → Impostazioni → Domini autorizzati).');
    throw e;
  } finally {
    // La sessione di David usa il suo token: quella Firebase non serve più
    await signOut(auth).catch(() => undefined);
  }
}
