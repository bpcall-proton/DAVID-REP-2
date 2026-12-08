import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, cached, dt, euro, num, perMinute } from '../lib/api';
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
  topup: { saleCentsPerMinute: number; minTopupCents: number; lowMinutes: number };
  transactions: Array<{ id: number; kind: string; description: string; amount_cents: number; minutes: number; credits: number; created_at: string }>;
  demoPayments: boolean;
}

const KIND: Record<string, string> = {
  plan: 'Piano',
  topup_minutes: 'Ricarica minuti',
  topup_ai: 'Ricarica AI',
  topup_credit: 'Ricarica credito',
  usage_minutes: 'Consumo voce',
  usage_ai: 'Consumo AI',
  admin: 'Accredito',
  trial: 'Prova',
};

export default function Service() {
  const { refresh } = useAuth();
  const [data, setData] = useState<ServiceData | null>(() => cached<ServiceData>('/service'));
  const [amount, setAmount] = useState(20);
  const [msg, setMsg] = useState('');
  const [params] = useSearchParams();
  const load = useCallback(() => api<ServiceData>('/service').then(setData), []);
  useEffect(() => {
    void load();
    const p = params.get('pagamento');
    if (p === 'ok') setMsg('Pagamento ricevuto: il servizio si aggiorna in pochi secondi.');
    if (p === 'annullato') setMsg('Pagamento annullato.');
  }, [load, params]);

  const buy = async (type: 'plan' | 'pack' | 'topup', id: string, amountCents?: number) => {
    setMsg('');
    try {
      const r = await api<{ url?: string; demo?: boolean }>('/service/checkout', { body: { type, id, amountCents } });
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

      {s.minutes_left <= data.topup.lowMinutes && (
        <div className="alert">
          {s.minutes_left <= 0 ? 'I tuoi minuti sono finiti.' : `I tuoi crediti stanno per finire: hai ancora ${num(s.minutes_left, 1)} minuti.`} Ricarica qui sotto per continuare.
        </div>
      )}

      <h2>Ricarica credito</h2>
      <div className="card topup">
        <p className="muted">
          Scegli quanto caricare: ricevi i minuti di voce e telefono a {perMinute(data.topup.saleCentsPerMinute)}.
        </p>
        <div className="row wrap">
          {[10, 20, 50, 100].map((v) => (
            <button key={v} className={amount === v ? 'btn' : 'btn-ghost'} onClick={() => setAmount(v)}>
              {v} €
            </button>
          ))}
          <label className="row">
            Altro importo
            <input type="number" min={data.topup.minTopupCents / 100} step="1" value={amount} onChange={(e) => setAmount(Number(e.target.value))} />€
          </label>
        </div>
        <div className="big">= {num((amount * 100) / data.topup.saleCentsPerMinute, 1)} minuti</div>
        <button className="btn" disabled={amount * 100 < data.topup.minTopupCents} onClick={() => buy('topup', '', Math.round(amount * 100))}>
          Ricarica {euro(Math.round(amount * 100))}
        </button>
        {amount * 100 < data.topup.minTopupCents && <div className="muted">Ricarica minima {euro(data.topup.minTopupCents)}.</div>}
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

      <h2>Crediti AI</h2>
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
