import { Capacitor } from '@capacitor/core';

/** Nell'app nativa le API stanno sul server pubblico (VITE_API_URL), nel web sullo stesso dominio. */
export const API_BASE = Capacitor.isNativePlatform() ? (import.meta.env.VITE_API_URL ?? '') : '';

const TOKEN = 'david_token';
export const getToken = () => localStorage.getItem(TOKEN);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN, t) : localStorage.removeItem(TOKEN));

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  const token = getToken();
  if (token) headers.Authorization = `Bearer ${token}`;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const r = await fetch(`${API_BASE}/api${path}`, {
    method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && token) {
    setToken(null);
    location.href = '/login';
  }
  if (!r.ok) throw new ApiError(data.error ?? `Errore ${r.status}`, r.status);
  return data as T;
}

export const euro = (cents: number) => new Intl.NumberFormat('it-IT', { style: 'currency', currency: 'EUR' }).format((cents || 0) / 100);
export const num = (n: number, d = 0) => new Intl.NumberFormat('it-IT', { maximumFractionDigits: d }).format(n || 0);
export const dt = (iso?: string | null) =>
  iso ? new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(iso.includes('T') ? iso : `${iso.replace(' ', 'T')}Z`)) : '—';
