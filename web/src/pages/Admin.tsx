import { useCallback, useEffect, useState } from 'react';
import { NavLink, Route, Routes, useNavigate, useParams } from 'react-router-dom';
import { api, dt, euro, num } from '../lib/api';

type Econ = { revenue_cents: number; provider_cost_cents: number; minutes_used: number; credits_used: number; ai_topups_cents: number; minute_topups_cents: number };

export default function Admin() {
  return (
    <div className="page">
      <h1>Amministrazione</h1>
      <nav className="tabs">
        <NavLink to="/admin" end>
          Statistiche
        </NavLink>
        <NavLink to="/admin/utenti">Utenti</NavLink>
        <NavLink to="/admin/piani">Piani e prezzi</NavLink>
        <NavLink to="/admin/audit">Audit</NavLink>
      </nav>
      <Routes>
        <Route index element={<Stats />} />
        <Route path="utenti" element={<Users />} />
        <Route path="utenti/:id" element={<UserCard />} />
        <Route path="piani" element={<Plans />} />
        <Route path="audit" element={<Audit />} />
      </Routes>
    </div>
  );
}

function Stats() {
  const [s, setS] = useState<any>(null);
  useEffect(() => void api('/admin/stats').then(setS), []);
  if (!s) return <p>Caricamento…</p>;
  const margin = s.revenueMonthCents - s.providerCostMonthCents;
  const maxRev = Math.max(1, ...s.daily.map((d: any) => d.revenue_cents));
  return (
    <>
      <div className="cards">
        <Kpi label="Utenti" value={num(s.users)} sub={`${num(s.activeUsers)} attivi · ${num(s.blockedUsers)} bloccati`} />
        <Kpi label="Abbonati paganti" value={num(s.paying)} />
        <Kpi label="MRR" value={euro(s.mrrCents)} />
        <Kpi label="Incassi del mese" value={euro(s.revenueMonthCents)} />
        <Kpi label="Costi AI/telefonia del mese" value={euro(s.providerCostMonthCents)} />
        <Kpi label="Margine del mese" value={euro(margin)} warn={margin < 0} />
        <Kpi label="Minuti usati nel mese" value={num(s.minutesMonth, 1)} />
        <Kpi label="Telefonate nel mese" value={num(s.callsMonth)} />
      </div>
      <h2>Ultimi 30 giorni</h2>
      <div className="chart">
        {s.daily.map((d: any) => (
          <div key={d.day} className="chart-col" title={`${d.day}: ${euro(d.revenue_cents)} · ${num(d.minutes, 1)} min`}>
            <span style={{ height: `${(d.revenue_cents / maxRev) * 100}%` }} />
            <small>{d.day.slice(8)}</small>
          </div>
        ))}
        {!s.daily.length && <p className="muted">Nessun movimento.</p>}
      </div>
    </>
  );
}

const Kpi = ({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) => (
  <div className={`card kpi ${warn ? 'kpi-warn' : ''}`}>
    <div className="muted">{label}</div>
    <div className="big">{value}</div>
    {sub && <div className="muted">{sub}</div>}
  </div>
);

function Users() {
  const [q, setQ] = useState('');
  const [rows, setRows] = useState<any[]>([]);
  const nav = useNavigate();
  const load = useCallback(() => api<any[]>(`/admin/users?q=${encodeURIComponent(q)}`).then(setRows), [q]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  return (
    <>
      <input className="search" placeholder="Cerca per nome o email" value={q} onChange={(e) => setQ(e.target.value)} />
      <table className="table clickable">
        <thead>
          <tr>
            <th>Utente</th>
            <th>Stato</th>
            <th>Piano</th>
            <th>Minuti</th>
            <th>Crediti</th>
            <th>Speso</th>
            <th>Costo provider</th>
            <th>Margine</th>
            <th>Ultimo accesso</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((u) => {
            const e = u.economics as Econ;
            const low = u.minutes_left <= 5 || u.credits_left <= 50;
            return (
              <tr key={u.id} onClick={() => nav(`/admin/utenti/${u.id}`)}>
                <td>
                  <b>{u.name || '—'}</b>
                  <div className="muted">{u.email}</div>
                </td>
                <td>
                  <span className={`tag tag-${u.status}`}>{u.status === 'active' ? 'attivo' : 'bloccato'}</span>
                  {u.role === 'admin' && <span className="tag">admin</span>}
                </td>
                <td>{u.plan_id ?? 'prova'}</td>
                <td className={low ? 'warn' : ''}>{num(u.minutes_left, 1)}</td>
                <td>{num(u.credits_left)}</td>
                <td>{euro(e.revenue_cents)}</td>
                <td>{euro(e.provider_cost_cents)}</td>
                <td className={e.revenue_cents - e.provider_cost_cents < 0 ? 'warn' : ''}>{euro(e.revenue_cents - e.provider_cost_cents)}</td>
                <td>{dt(u.last_login_at)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}

function UserCard() {
  const { id } = useParams();
  const nav = useNavigate();
  const [d, setD] = useState<any>(null);
  const [credit, setCredit] = useState({ minutes: 0, credits: 0, note: '' });
  const [openaiKey, setOpenaiKey] = useState('');
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api(`/admin/users/${id}`).then(setD), [id]);
  useEffect(() => void load(), [load]);
  if (!d) return <p>Caricamento…</p>;
  const u = d.user;
  const e = d.economics as Econ;
  const act = async (fn: () => Promise<unknown>, ok: string) => {
    setMsg('');
    try {
      await fn();
      setMsg(ok);
      await load();
    } catch (err) {
      setMsg((err as Error).message);
    }
  };
  return (
    <>
      <div className="card user-head">
        <div>
          <h2>{u.name || u.email}</h2>
          <div className="muted">
            {u.email} · {u.phone_number || 'nessun numero'} · iscritto {dt(u.created_at)} · ultimo accesso {dt(u.last_login_at)}
          </div>
        </div>
        <div className="row">
          <button
            className="btn-ghost"
            onClick={() => act(() => api(`/admin/users/${id}/status`, { body: { status: u.status === 'active' ? 'blocked' : 'active' } }), 'Stato aggiornato.')}
          >
            {u.status === 'active' ? 'Blocca' : 'Sblocca'}
          </button>
          <button className="btn-ghost" onClick={() => act(() => api(`/admin/users/${id}/role`, { body: { role: u.role === 'admin' ? 'user' : 'admin' } }), 'Ruolo aggiornato.')}>
            {u.role === 'admin' ? 'Rimuovi admin' : 'Rendi admin'}
          </button>
          <button
            className="btn-danger"
            onClick={() => confirm(`Cancellare definitivamente ${u.email} e tutti i suoi dati?`) && api(`/admin/users/${id}`, { method: 'DELETE' }).then(() => nav('/admin/utenti'))}
          >
            Cancella
          </button>
        </div>
      </div>
      {msg && <div className="alert alert-info">{msg}</div>}
      <div className="cards">
        <Kpi label="Piano" value={d.subscription.plan_id ?? 'prova'} sub={`rinnovo ${dt(d.subscription.renews_at)} · ${d.subscription.auto_renew ? 'auto' : 'manuale'}`} />
        <Kpi label="Minuti rimasti" value={num(d.subscription.minutes_left, 1)} sub={`${num(e.minutes_used, 1)} usati`} />
        <Kpi label="Crediti AI" value={num(d.subscription.credits_left)} sub={`${num(e.credits_used)} usati`} />
        <Kpi label="Totale speso" value={euro(e.revenue_cents)} sub={`ricariche AI ${euro(e.ai_topups_cents)} · minuti ${euro(e.minute_topups_cents)}`} />
        <Kpi label="Costo provider" value={euro(e.provider_cost_cents)} />
        <Kpi label="Margine" value={euro(e.revenue_cents - e.provider_cost_cents)} warn={e.revenue_cents - e.provider_cost_cents < 0} />
      </div>
      <div className="card">
        <h2>Integrazioni</h2>
        <div className="row wrap">
          {Object.entries(d.integrations).map(([k, v]) => (
            <span key={k} className={`tag ${v === true ? 'tag-active' : v === false ? '' : 'tag-info'}`}>
              {k}: {typeof v === 'boolean' ? (v ? 'sì' : 'no') : String(v)}
            </span>
          ))}
          <span className="tag">appuntamenti: {d.appointments}</span>
        </div>
      </div>
      <form
        className="card form-grid"
        onSubmit={(ev) => {
          ev.preventDefault();
          void act(() => api(`/admin/users/${id}/openai-key`, { method: 'PUT', body: { key: openaiKey } }).then(() => setOpenaiKey('')), 'Chiave OpenAI salvata.');
        }}
      >
        <h2>Chiave OpenAI dell'utente</h2>
        <p className="muted">
          {d.openaiKey.admin
            ? `Assegnata da te: ${d.openaiKey.admin}. Ha la precedenza sulla chiave personale e l'utente non la può vedere né cambiare.`
            : d.openaiKey.own
              ? 'Nessuna chiave assegnata: usa la sua chiave personale.'
              : d.openaiKey.platform
                ? 'Nessuna chiave assegnata: usa la chiave della piattaforma.'
                : 'Nessuna chiave: Sofia non può parlare finché non ne assegni una.'}{' '}
          Crea su OpenAI una chiave (meglio un progetto) solo per questo utente: in OpenAI → Usage vedi i suoi costi e puoi mettere un limite di spesa.
        </p>
        <label>
          Nuova chiave
          <input type="password" autoComplete="off" placeholder="sk-…" value={openaiKey} onChange={(e2) => setOpenaiKey(e2.target.value)} />
        </label>
        <div className="row">
          <button className="btn" disabled={!openaiKey.trim()}>
            Salva chiave
          </button>
          {d.openaiKey.admin && (
            <button type="button" className="btn-ghost" onClick={() => act(() => api(`/admin/users/${id}/openai-key`, { method: 'PUT', body: { key: '' } }), 'Chiave OpenAI rimossa.')}>
              Rimuovi
            </button>
          )}
        </div>
      </form>
      <form
        className="card form-grid"
        onSubmit={(ev) => {
          ev.preventDefault();
          void act(() => api(`/admin/users/${id}/credit`, { body: credit }), 'Accredito eseguito.');
        }}
      >
        <h2>Accredito manuale</h2>
        <label>
          Minuti
          <input type="number" step="1" value={credit.minutes} onChange={(e2) => setCredit({ ...credit, minutes: Number(e2.target.value) })} />
        </label>
        <label>
          Crediti AI
          <input type="number" step="1" value={credit.credits} onChange={(e2) => setCredit({ ...credit, credits: Number(e2.target.value) })} />
        </label>
        <label>
          Nota
          <input value={credit.note} onChange={(e2) => setCredit({ ...credit, note: e2.target.value })} />
        </label>
        <button className="btn">Accredita</button>
      </form>
      <h2>Movimenti</h2>
      <table className="table">
        <thead>
          <tr>
            <th>Data</th>
            <th>Tipo</th>
            <th>Descrizione</th>
            <th>Minuti</th>
            <th>Crediti</th>
            <th>Importo</th>
            <th>Costo provider</th>
          </tr>
        </thead>
        <tbody>
          {d.transactions.map((t: any) => (
            <tr key={t.id}>
              <td>{dt(t.created_at)}</td>
              <td>{t.kind}</td>
              <td>{t.description}</td>
              <td>{t.minutes ? num(t.minutes, 1) : ''}</td>
              <td>{t.credits ? num(t.credits) : ''}</td>
              <td>{t.amount_cents ? euro(t.amount_cents) : ''}</td>
              <td>{t.provider_cost_cents ? euro(t.provider_cost_cents) : ''}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <h2>Telefonate</h2>
      <ul className="list">
        {d.calls.map((c: any) => (
          <li key={c.id}>
            <span className="tag">{c.direction}</span> {c.caller} → {c.callee} <span className="muted">{dt(c.started_at)} · {Math.round(c.seconds / 60)} min</span>
            {c.summary && <div className="msg-body">{c.summary}</div>}
          </li>
        ))}
        {!d.calls.length && <li className="muted">Nessuna telefonata.</li>}
      </ul>
    </>
  );
}

function Plans() {
  const [rows, setRows] = useState<any[]>([]);
  const [msg, setMsg] = useState('');
  const load = useCallback(() => api<any[]>('/admin/plans').then(setRows), []);
  useEffect(() => void load(), [load]);
  const save = async (p: any) => {
    setMsg('');
    try {
      await api(`/admin/plans/${p.id}`, { method: 'PUT', body: { ...p, active: Boolean(p.active) } });
      setMsg(`Piano ${p.name} salvato.`);
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const upd = (i: number, k: string, v: unknown) => setRows(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  return (
    <>
      {msg && <div className="alert alert-info">{msg}</div>}
      <table className="table">
        <thead>
          <tr>
            <th>ID</th>
            <th>Nome</th>
            <th>Prezzo (cent)</th>
            <th>Minuti</th>
            <th>Crediti AI</th>
            <th>Giorni</th>
            <th>Descrizione</th>
            <th>Attivo</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {rows.map((p, i) => (
            <tr key={i}>
              <td>{p.isNew ? <input value={p.id} onChange={(e) => upd(i, 'id', e.target.value)} /> : p.id}</td>
              <td>
                <input value={p.name} onChange={(e) => upd(i, 'name', e.target.value)} />
              </td>
              {(['price_cents', 'minutes', 'ai_credits', 'period_days'] as const).map((k) => (
                <td key={k}>
                  <input type="number" value={p[k]} onChange={(e) => upd(i, k, Number(e.target.value))} />
                </td>
              ))}
              <td>
                <input value={p.description} onChange={(e) => upd(i, 'description', e.target.value)} />
              </td>
              <td>
                <input type="checkbox" checked={Boolean(p.active)} onChange={(e) => upd(i, 'active', e.target.checked)} />
              </td>
              <td>
                <button className="btn" onClick={() => save(p)} disabled={!p.id}>
                  Salva
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <button
        className="btn-ghost"
        onClick={() => setRows([...rows, { isNew: true, id: '', name: '', price_cents: 0, minutes: 0, ai_credits: 0, period_days: 30, description: '', active: 1 }])}
      >
        + Nuovo piano
      </button>
    </>
  );
}

function Audit() {
  const [rows, setRows] = useState<any[]>([]);
  useEffect(() => void api<any[]>('/admin/audit').then(setRows), []);
  return (
    <table className="table">
      <thead>
        <tr>
          <th>Data</th>
          <th>Operatore</th>
          <th>Azione</th>
          <th>Utente</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((a) => (
          <tr key={a.id}>
            <td>{dt(a.created_at)}</td>
            <td>{a.actor}</td>
            <td>{a.action}</td>
            <td>{a.target}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
