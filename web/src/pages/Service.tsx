import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, dt, euro, num } from '../lib/api';
import { useAuth } from '../lib/auth';

interface Plan {
  id: string;
  name: string;
  price_cents: number;
  minutes: number;
  ai_credits: number;
  period_days: number;
  description: string;
}
interface ServiceData {
  subscription: { plan_id: string | null; minutes_left: number; credits_left: number; renews_at: string | null; auto_renew: number; status: string };
  plan: Plan | null;
  plans: Plan[];
  packs: Array<{ id: string; kind: 'minutes' | 'credits'; name: string; price_cents: number; amount: number }>;
  transactions: Array<{ id: number; kind: string; description: string; amount_cents: number; minutes: number; credits: number; created_at: string }>;
  demoPayments: boolean;
}

const KIND: Record<string, string> = {
  plan: 'Piano',
  topup_minutes: 'Ricarica minuti',
  topup_ai: 'Ricarica AI',
  usage_minutes: 'Consumo voce',
  usage_ai: 'Consumo AI',
  admin: 'Accredito',
  trial: 'Prova',
};

export default function Service() {
  const { refresh } = useAuth();
  const [data, setData] = useState<ServiceData | null>(null);
  const [msg, setMsg] = useState('');
  const [params] = useSearchParams();
  const load = useCallback(() => api<ServiceData>('/service').then(setData), []);
  useEffect(() => {
    void load();
    const p = params.get('pagamento');
    if (p === 'ok') setMsg('Pagamento ricevuto: il servizio si aggiorna in pochi secondi.');
    if (p === 'annullato') setMsg('Pagamento annullato.');
  }, [load, params]);

  const buy = async (type: 'plan' | 'pack', id: string) => {
    setMsg('');
    try {
      const r = await api<{ url?: string; demo?: boolean }>('/service/checkout', { body: { type, id } });
      if (r.url) location.href = r.url;
      else {
        setMsg('Acquisto registrato (modalità demo, senza addebito).');
        await Promise.all([load(), refresh()]);
      }
    } catch (e) {
      setMsg((e as Error).message);
    }
  };

  if (!data) return <div className="page">Caricamento…</div>;
  const s = data.subscription;
  const planMinutes = data.plan?.minutes ?? 0;
  const pct = Math.min(100, (s.minutes_left / Math.max(planMinutes, s.minutes_left, 1)) * 100);

  return (
    <div className="page">
      <h1>Servizio</h1>
      {msg && <div className="alert alert-info">{msg}</div>}
      <div className="cards">
        <div className="card">
          <div className="muted">Piano attivo</div>
          <div className="big">{data.plan?.name ?? 'Prova gratuita'}</div>
          <div className={`tag tag-${s.status}`}>{({ active: 'attivo', expired: 'scaduto', trial: 'prova', none: 'nessun piano' } as Record<string, string>)[s.status] ?? s.status}</div>
          <div className="muted">Rinnovo: {dt(s.renews_at)}</div>
          <label className="row">
            <input
              type="checkbox"
              checked={Boolean(s.auto_renew)}
              onChange={(e) => api('/service/auto-renew', { body: { enabled: e.target.checked } }).then(load)}
            />
            Rinnovo automatico
          </label>
        </div>
        <div className="card">
          <div className="muted">Minuti rimasti (voce e telefono)</div>
          <div className="big">{num(s.minutes_left, 1)}</div>
          <div className="bar">
            <span style={{ width: `${pct}%` }} />
          </div>
        </div>
        <div className="card">
          <div className="muted">Crediti AI</div>
          <div className="big">{num(s.credits_left)}</div>
          <div className="muted">Usati per ricerche, email, compiti Pro e riassunti.</div>
        </div>
      </div>

      <h2>Rinnova o cambia piano</h2>
      <div className="cards">
        {data.plans.map((p) => (
          <div key={p.id} className={`card plan ${p.id === s.plan_id ? 'plan-on' : ''}`}>
            <div className="big">{p.name}</div>
            <div className="price">
              {euro(p.price_cents)} <span className="muted">/ {p.period_days} giorni</span>
            </div>
            <ul>
              <li>{num(p.minutes)} minuti voce e telefono</li>
              <li>{num(p.ai_credits)} crediti AI</li>
            </ul>
            <p className="muted">{p.description}</p>
            <button className="btn" onClick={() => buy('plan', p.id)}>
              {p.id === s.plan_id ? 'Rinnova' : 'Scegli'}
            </button>
          </div>
        ))}
      </div>

      <h2>Ricariche</h2>
      <div className="cards">
        {data.packs.map((p) => (
          <div key={p.id} className="card">
            <div className="big">{p.name}</div>
            <div className="price">{euro(p.price_cents)}</div>
            <button className="btn-ghost" onClick={() => buy('pack', p.id)}>
              Acquista
            </button>
          </div>
        ))}
      </div>
      {data.demoPayments && <p className="muted">Pagamenti in modalità demo: configura STRIPE_SECRET_KEY per gli addebiti reali.</p>}

      <h2>Storico</h2>
      <table className="table">
        <thead>
          <tr>
            <th>Data</th>
            <th>Tipo</th>
            <th>Descrizione</th>
            <th>Minuti</th>
            <th>Crediti</th>
            <th>Importo</th>
          </tr>
        </thead>
        <tbody>
          {data.transactions.map((t) => (
            <tr key={t.id}>
              <td>{dt(t.created_at)}</td>
              <td>{KIND[t.kind] ?? t.kind}</td>
              <td>{t.description}</td>
              <td>{t.minutes ? num(t.minutes, 1) : ''}</td>
              <td>{t.credits ? num(t.credits) : ''}</td>
              <td>{t.amount_cents ? euro(t.amount_cents) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
