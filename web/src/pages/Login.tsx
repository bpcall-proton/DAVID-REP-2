import { useState } from 'react';
import { api, getServerUrl, isNative, setServerUrl } from '../lib/api';
import { useAuth } from '../lib/auth';

export default function Login() {
  const { login } = useAuth();
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [form, setForm] = useState({ name: '', email: '', password: '' });
  const [server, setServer] = useState(getServerUrl());
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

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
        <button type="button" className="btn-ghost" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>
          {mode === 'login' ? 'Non hai un account? Registrati' : 'Hai già un account? Accedi'}
        </button>
      </form>
    </div>
  );
}
