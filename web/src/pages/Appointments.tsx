import { useCallback, useEffect, useMemo, useState } from 'react';
import EventModal, { type Appt } from '../components/EventModal';
import { RELOAD_EVENT } from '../assistant/AssistantContext';
import { api } from '../lib/api';
import { addDays, colorOf, fmt, fromLocal, startOfDay, startOfWeek, ymd } from '../lib/dates';

type Range = 'oggi' | 'domani' | 'settimana' | '7' | '30' | 'passati' | 'personalizzato';
const LABELS: Record<Range, string> = {
  oggi: 'Oggi',
  domani: 'Domani',
  settimana: 'Questa settimana',
  '7': 'Prossimi 7 giorni',
  '30': 'Prossimi 30 giorni',
  passati: 'Ultimi 30 giorni',
  personalizzato: 'Dal… al…',
};

function bounds(r: Range, custom: { from: string; to: string }) {
  const t = startOfDay(new Date());
  switch (r) {
    case 'oggi':
      return [t, addDays(t, 1)];
    case 'domani':
      return [addDays(t, 1), addDays(t, 2)];
    case 'settimana':
      return [startOfWeek(t), addDays(startOfWeek(t), 7)];
    case '7':
      return [t, addDays(t, 7)];
    case '30':
      return [t, addDays(t, 30)];
    case 'passati':
      return [addDays(t, -30), t];
    default:
      return [fromLocal(custom.from), addDays(fromLocal(custom.to), 1)];
  }
}

/** Elenco appuntamenti con filtro per giorni, ricerca e origine. */
export default function Appointments() {
  const [range, setRange] = useState<Range>('7');
  const [custom, setCustom] = useState(() => ({ from: ymd(new Date()), to: ymd(addDays(new Date(), 14)) }));
  const [q, setQ] = useState('');
  const [source, setSource] = useState('');
  const [items, setItems] = useState<Appt[]>([]);
  const [modal, setModal] = useState<{ appt?: Appt } | null>(null);
  const [from, to] = bounds(range, custom);

  const load = useCallback(
    () => api<Appt[]>(`/appointments?from=${from.toISOString()}&to=${to.toISOString()}`).then(setItems).catch(() => undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [from.getTime(), to.getTime()],
  );
  useEffect(() => {
    void load();
    addEventListener(RELOAD_EVENT, load);
    return () => removeEventListener(RELOAD_EVENT, load);
  }, [load]);

  const filtered = useMemo(() => {
    const s = q.trim().toLowerCase();
    return items.filter(
      (a) =>
        (!source || a.source === source) &&
        (!s || [a.title, a.contact_name, a.contact_email, a.contact_phone, a.location, a.notes].some((v) => v?.toLowerCase().includes(s))),
    );
  }, [items, q, source]);
  const groups = useMemo(() => {
    const m = new Map<string, Appt[]>();
    for (const a of filtered) {
      const k = ymd(new Date(a.starts_at));
      m.set(k, [...(m.get(k) ?? []), a]);
    }
    return [...m.entries()];
  }, [filtered]);
  const sources = [...new Set(items.map((a) => a.source))];

  return (
    <div className="page">
      <div className="page-head">
        <h1>Appuntamenti</h1>
        <button className="btn" onClick={() => setModal({})}>
          + Nuovo
        </button>
      </div>
      <div className="filters">
        {(Object.keys(LABELS) as Range[]).map((r) => (
          <button key={r} className={`chip ${range === r ? 'chip-on' : ''}`} onClick={() => setRange(r)}>
            {LABELS[r]}
          </button>
        ))}
      </div>
      <div className="filters">
        {range === 'personalizzato' && (
          <>
            <input type="date" value={custom.from} onChange={(e) => setCustom({ ...custom, from: e.target.value })} />
            <input type="date" value={custom.to} onChange={(e) => setCustom({ ...custom, to: e.target.value })} />
          </>
        )}
        <input placeholder="Cerca titolo, cliente, telefono…" value={q} onChange={(e) => setQ(e.target.value)} />
        <select value={source} onChange={(e) => setSource(e.target.value)}>
          <option value="">Tutte le origini</option>
          {sources.map((s) => (
            <option key={s}>{s}</option>
          ))}
        </select>
      </div>
      <p className="muted">
        {filtered.length} appuntamenti · {fmt(from, { day: 'numeric', month: 'short' })} – {fmt(addDays(to, -1), { day: 'numeric', month: 'short', year: 'numeric' })}
      </p>
      {groups.map(([day, list]) => (
        <section key={day} className="day-group">
          <h2>{fmt(new Date(`${day}T12:00`), { weekday: 'long', day: 'numeric', month: 'long' })}</h2>
          {list.map((a) => (
            <button key={a.id} className="appt-row card" onClick={() => setModal({ appt: a })} style={{ '--ev': colorOf(a.color) } as React.CSSProperties}>
              <span className="appt-time">
                {a.all_day ? 'Tutto il giorno' : `${fmt(new Date(a.starts_at), { hour: '2-digit', minute: '2-digit' })} – ${fmt(new Date(a.ends_at), { hour: '2-digit', minute: '2-digit' })}`}
              </span>
              <span className="appt-main">
                <b>{a.title}</b>
                <span className="muted">{[a.contact_name, a.contact_phone, a.contact_email, a.location].filter(Boolean).join(' · ')}</span>
              </span>
              <span className="tag">{a.source}</span>
            </button>
          ))}
        </section>
      ))}
      {!groups.length && <p className="muted">Nessun appuntamento nel periodo scelto.</p>}
      {modal && <EventModal appt={modal.appt} start={modal.appt ? undefined : new Date(Math.max(Date.now(), from.getTime()) + 3600000)} onClose={() => setModal(null)} onSaved={load} />}
    </div>
  );
}
