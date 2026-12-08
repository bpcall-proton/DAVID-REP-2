import { useEffect, useState } from 'react';
import { api, getServerUrl, isNative, setServerUrl } from '../lib/api';
import { useAuth } from '../lib/auth';
import { authConfig, googleSupported, signInWithGoogle } from '../lib/google';

export default function Login() {
  const { login } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [server, setServer] = useState(getServerUrl());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [google, setGoogle] = useState(false);

  useEffect(() => {
    if (googleSupported) void authConfig().then((c) => setGoogle(Boolean(c.firebase)));
  }, []);

  const withGoogle = async () => {
    setError('');
    setBusy(true);
    try {
      await login(await signInWithGoogle());
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      if (isNative) {
        if (!/^https?:\/\/\S+$/.test(server.trim())) throw new Error('Inserisci l\'indirizzo del server di David (es. https://david.tuodominio.it)');
        setServerUrl(server);
      }
      const r = await api<{ token: string }>(`/auth/${mode}`, { body: form });
      await login(r.token);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="login">
      <div className="login-glow" />
      <form className="card login-card" onSubmit={submit}>
        <h1>
          <span className="brand-dot" /> David
        </h1>
        <p className="muted">Il tuo assistente personale e segretaria telefonica con intelligenza artificiale.</p>
        {isNative && (
          <label>
            Indirizzo server David
            <input type="url" value={server} onChange={(e) => setServer(e.target.value)} placeholder="https://david.tuodominio.it" required />
          </label>
        )}
        {mode === 'register' && (
          <label>
            Nome
            <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required />
          </label>
        )}
        <label>
          Email
          <input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} required autoComplete="email" />
        </label>
        <label>
          Password
          <input
            type="password"
            value={form.password}
            onChange={(e) => setForm({ ...form, password: e.target.value })}
            required
            minLength={mode === 'register' ? 8 : 1}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
          />
        </label>
        {error && <div className="alert">{error}</div>}
        <button className="btn" disabled={busy}>
          {mode === 'login' ? 'Accedi' : 'Crea account (prova gratuita)'}
        </button>
        {google && (
          <>
            <div className="login-or">oppure</div>
            <button type="button" className="btn-google" onClick={withGoogle} disabled={busy}>
              <svg viewBox="0 0 48 48" width="18" height="18" aria-hidden="true">
                <path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z" />
                <path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
                <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
                <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
              </svg>
              {mode === 'login' ? 'Accedi con Google' : 'Registrati con Google'}
            </button>
          </>
        )}
        <button type="button" className="btn-ghost" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'Non hai un account? Registrati' : 'Hai già un account? Accedi'}
        </button>
      </form>
    </div>
  );
}
