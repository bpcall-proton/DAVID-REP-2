import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import EventModal, { type Appt } from '../components/EventModal';
import { RELOAD_EVENT } from '../assistant/AssistantContext';
import { api, dt } from '../lib/api';
import { DAY, WEEKDAYS, addDays, colorOf, fmt, sameDay, startOfDay, startOfMonth, startOfWeek } from '../lib/dates';

type View = 'giorno' | 'settimana' | 'mese';
const HOUR_PX = 48;

interface GoogleStatus {
  available: boolean;
  connected: boolean;
  email: string;
  lastSync: string;
}

function range(view: View, cursor: Date) {
  if (view === 'giorno') return { from: startOfDay(cursor), days: 1 };
  if (view === 'settimana') return { from: startOfWeek(cursor), days: 7 };
  return { from: startOfWeek(startOfMonth(cursor)), days: 42 };
}

/** Agenda in stile Google Calendar: giorno, settimana, mese, sincronizzata con Google. */
export default function Calendar() {
  const [view, setView] = useState<View>(() => (innerWidth < 760 ? 'giorno' : 'settimana'));
  const [cursor, setCursor] = useState(() => new Date());
  const [items, setItems] = useState<Appt[]>([]);
  const [modal, setModal] = useState<{ appt?: Appt; start?: Date } | null>(null);
  const [google, setGoogle] = useState<GoogleStatus | null>(null);
  const [msg, setMsg] = useState('');
  const [syncing, setSyncing] = useState(false);
  const [params, setParams] = useSearchParams();
  const { from, days } = range(view, cursor);
  const to = addDays(from, days);

  const load = useCallback(
    () => api<Appt[]>(`/appointments?from=${from.toISOString()}&to=${to.toISOString()}`).then(setItems).catch(() => undefined),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [from.getTime(), days],
  );
  const loadGoogle = useCallback(() => api<GoogleStatus>('/google/status').then(setGoogle).catch(() => undefined), []);

  useEffect(() => {
    void load();
    const id = setInterval(load, 60000);
    addEventListener(RELOAD_EVENT, load);
    return () => {
      clearInterval(id);
      removeEventListener(RELOAD_EVENT, load);
    };
  }, [load]);

  useEffect(() => {
    void loadGoogle();
    const g = params.get('google');
    if (g) {
      setMsg(g === 'ok' ? 'Google Calendar collegato: sincronizzazione in corso.' : g === 'annullato' ? 'Collegamento annullato.' : 'Collegamento a Google non riuscito.');
      setParams({}, { replace: true });
      if (g === 'ok') setTimeout(() => void sync(), 1500);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const sync = async () => {
    setSyncing(true);
    setMsg('');
    try {
      const r = await api<{ imported: number; removed: number; exported: number }>('/google/sync', { body: {} });
      setMsg(`Sincronizzato: ${r.imported} nuovi da Google, ${r.exported} inviati a Google, ${r.removed} rimossi.`);
      void load();
      void loadGoogle();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSyncing(false);
    }
  };
  const connect = async () => {
    try {
      const r = await api<{ url: string }>('/google/connect', { body: {} });
      location.href = r.url;
    } catch (e) {
      setMsg((e as Error).message);
    }
  };
  const disconnect = async () => {
    if (!confirm('Scollegare Google Calendar? Gli appuntamenti restano in David.')) return;
    await api('/google', { method: 'DELETE' });
    void loadGoogle();
  };

  const move = (n: number) => {
    if (view === 'giorno') setCursor(addDays(cursor, n));
    else if (view === 'settimana') setCursor(addDays(cursor, 7 * n));
    else setCursor(new Date(cursor.getFullYear(), cursor.getMonth() + n, 1));
  };
  const title =
    view === 'mese'
      ? fmt(cursor, { month: 'long', year: 'numeric' })
      : view === 'giorno'
        ? fmt(cursor, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
        : `${fmt(from, { day: 'numeric', month: 'short' })} – ${fmt(addDays(from, 6), { day: 'numeric', month: 'short', year: 'numeric' })}`;

  const reschedule = async (a: Appt, start: Date) => {
    const len = new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime();
    const body = { starts_at: start.toISOString(), ends_at: new Date(start.getTime() + len).toISOString() };
    try {
      await api(`/appointments/${a.id}`, { method: 'PATCH', body });
    } catch (e) {
      if (confirm(`${(e as Error).message}. Spostare comunque?`)) await api(`/appointments/${a.id}`, { method: 'PATCH', body: { ...body, force: true } });
    }
    void load();
  };

  return (
    <div className="cal">
      <aside className="cal-side">
        <button className="btn cal-create" onClick={() => setModal({ start: roundedNow(cursor) })}>
          + Crea
        </button>
        <MiniMonth cursor={cursor} onPick={(d) => setCursor(d)} items={items} />
        <div className="card cal-google">
          <b>Google Calendar</b>
          {!google ? null : !google.available ? (
            <p className="muted">Non ancora attivo sulla piattaforma: l’amministratore deve impostare le credenziali Google.</p>
          ) : google.connected ? (
            <>
              <p className="muted">
                Collegato{google.email && <> a {google.email}</>}
                <br />
                Ultima sincronizzazione: {google.lastSync ? dt(google.lastSync) : 'mai'}
              </p>
              <div className="row">
                <button className="btn-ghost" onClick={sync} disabled={syncing}>
                  {syncing ? 'Sincronizzo…' : 'Sincronizza ora'}
                </button>
                <button className="btn-ghost" onClick={disconnect}>
                  Scollega
                </button>
              </div>
            </>
          ) : (
            <>
              <p className="muted">Collega il tuo account: gli eventi arrivano in David e ciò che crei qui va su Google (ogni 5 minuti e a ogni modifica).</p>
              <button className="btn" onClick={connect}>
                Collega Google
              </button>
            </>
          )}
        </div>
      </aside>

      <section className="cal-main">
        <div className="cal-toolbar">
          <button className="btn-ghost" onClick={() => setCursor(new Date())}>
            Oggi
          </button>
          <button className="icon-btn" onClick={() => move(-1)} aria-label="Precedente">
            ‹
          </button>
          <button className="icon-btn" onClick={() => move(1)} aria-label="Successivo">
            ›
          </button>
          <h1 className="cal-title">{title}</h1>
          <div className="seg">
            {(['giorno', 'settimana', 'mese'] as View[]).map((v) => (
              <button key={v} className={view === v ? 'seg-on' : ''} onClick={() => setView(v)}>
                {v.charAt(0).toUpperCase() + v.slice(1)}
              </button>
            ))}
          </div>
        </div>
        {msg && <div className="note">{msg}</div>}
        {view === 'mese' ? (
          <MonthGrid
            from={from}
            cursor={cursor}
            items={items}
            onDay={(d) => {
              setCursor(d);
              setView('giorno');
            }}
            onNew={(d) => setModal({ start: new Date(d.getFullYear(), d.getMonth(), d.getDate(), 9) })}
            onOpen={(a) => setModal({ appt: a })}
          />
        ) : (
          <TimeGrid from={from} days={days} items={items} onNew={(d) => setModal({ start: d })} onOpen={(a) => setModal({ appt: a })} onMove={reschedule} />
        )}
      </section>

      {modal && <EventModal appt={modal.appt} start={modal.start} onClose={() => setModal(null)} onSaved={load} />}
    </div>
  );
}

const roundedNow = (day: Date) => {
  const n = new Date();
  const d = sameDay(day, n) ? n : new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9);
  d.setMinutes(d.getMinutes() < 30 ? 30 : 60, 0, 0);
  return d;
};

const byDay = (items: Appt[], d: Date) => {
  const s = startOfDay(d).getTime();
  const e = s + DAY;
  return items.filter((a) => new Date(a.starts_at).getTime() < e && new Date(a.ends_at).getTime() > s);
};

function MiniMonth({ cursor, onPick, items }: { cursor: Date; onPick: (d: Date) => void; items: Appt[] }) {
  const [month, setMonth] = useState(startOfMonth(cursor));
  useEffect(() => setMonth(startOfMonth(cursor)), [cursor]);
  const first = startOfWeek(month);
  const today = new Date();
  return (
    <div className="mini-month">
      <div className="mini-head">
        <span>{fmt(month, { month: 'long', year: 'numeric' })}</span>
        <button className="icon-btn" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}>
          ‹
        </button>
        <button className="icon-btn" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}>
          ›
        </button>
      </div>
      <div className="mini-grid">
        {WEEKDAYS.map((w) => (
          <span key={w} className="muted">
            {w[0]}
          </span>
        ))}
        {Array.from({ length: 42 }, (_, i) => addDays(first, i)).map((d) => (
          <button
            key={d.toISOString()}
            className={`mini-day ${d.getMonth() !== month.getMonth() ? 'out' : ''} ${sameDay(d, today) ? 'today' : ''} ${sameDay(d, cursor) ? 'sel' : ''} ${byDay(items, d).length ? 'has' : ''}`}
            onClick={() => onPick(d)}
          >
            {d.getDate()}
          </button>
        ))}
      </div>
    </div>
  );
}

function MonthGrid({ from, cursor, items, onDay, onNew, onOpen }: { from: Date; cursor: Date; items: Appt[]; onDay: (d: Date) => void; onNew: (d: Date) => void; onOpen: (a: Appt) => void }) {
  const today = new Date();
  return (
    <div className="month">
      {WEEKDAYS.map((w) => (
        <div key={w} className="month-wd">
          {w}
        </div>
      ))}
      {Array.from({ length: 42 }, (_, i) => addDays(from, i)).map((d) => {
        const list = byDay(items, d);
        return (
          <div key={d.toISOString()} className={`month-cell ${d.getMonth() !== cursor.getMonth() ? 'out' : ''}`} onClick={() => onNew(d)}>
            <button
              className={`month-num ${sameDay(d, today) ? 'today' : ''}`}
              onClick={(e) => {
                e.stopPropagation();
                onDay(d);
              }}
            >
              {d.getDate()}
            </button>
            {list.slice(0, 3).map((a) => (
              <button
                key={a.id}
                className={`month-ev ${a.all_day ? 'allday' : ''}`}
                style={{ '--ev': colorOf(a.color) } as React.CSSProperties}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpen(a);
                }}
              >
                {!a.all_day && <span>{fmt(new Date(a.starts_at), { hour: '2-digit', minute: '2-digit' })}</span>} {a.title}
              </button>
            ))}
            {list.length > 3 && (
              <button
                className="month-more"
                onClick={(e) => {
                  e.stopPropagation();
                  onDay(d);
                }}
              >
                +{list.length - 3} altri
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

/** Disposizione in colonne degli eventi sovrapposti, come fa Google. */
function layout(list: Appt[], day: Date) {
  const s0 = startOfDay(day).getTime();
  const evs = list
    .filter((a) => !a.all_day)
    .map((a) => ({ a, s: Math.max(new Date(a.starts_at).getTime(), s0), e: Math.min(new Date(a.ends_at).getTime(), s0 + DAY) }))
    .sort((x, y) => x.s - y.s || y.e - x.e);
  const out: Array<{ a: Appt; s: number; e: number; col: number; cols: number }> = [];
  let group: typeof out = [];
  let groupEnd = 0;
  const flush = () => {
    const cols = Math.max(1, ...group.map((g) => g.col + 1));
    group.forEach((g) => (g.cols = cols));
    out.push(...group);
    group = [];
  };
  for (const ev of evs) {
    if (group.length && ev.s >= groupEnd) flush();
    const used = new Set(group.filter((g) => g.e > ev.s).map((g) => g.col));
    let col = 0;
    while (used.has(col)) col++;
    group.push({ ...ev, col, cols: 1 });
    groupEnd = Math.max(groupEnd, ev.e);
  }
  flush();
  return out.map((o) => ({ ...o, top: ((o.s - s0) / 3600000) * HOUR_PX, height: Math.max(18, ((o.e - o.s) / 3600000) * HOUR_PX) }));
}

function TimeGrid({ from, days, items, onNew, onOpen, onMove }: { from: Date; days: number; items: Appt[]; onNew: (d: Date) => void; onOpen: (a: Appt) => void; onMove: (a: Appt, d: Date) => void }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(new Date());
  const cols = useMemo(() => Array.from({ length: days }, (_, i) => addDays(from, i)), [from, days]);
  const dragging = useRef<{ a: Appt; offset: number } | null>(null);
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 7 * HOUR_PX;
    const id = setInterval(() => setNow(new Date()), 60000);
    return () => clearInterval(id);
  }, []);
  const at = (day: Date, y: number) => {
    const min = Math.max(0, Math.min(24 * 60 - 15, Math.round(((y / HOUR_PX) * 60) / 15) * 15));
    return new Date(day.getFullYear(), day.getMonth(), day.getDate(), 0, min);
  };
  const today = new Date();
  return (
    <div className="tg" style={{ '--cols': days } as React.CSSProperties}>
      <div className="tg-head">
        <div className="tg-gutter" />
        {cols.map((d) => (
          <div key={d.toISOString()} className={`tg-day ${sameDay(d, today) ? 'today' : ''}`}>
            <span>{fmt(d, { weekday: 'short' })}</span>
            <b>{d.getDate()}</b>
          </div>
        ))}
      </div>
      <div className="tg-allday">
        <div className="tg-gutter muted">tutto il giorno</div>
        {cols.map((d) => (
          <div key={d.toISOString()} className="tg-allday-cell">
            {byDay(items, d)
              .filter((a) => a.all_day)
              .map((a) => (
                <button key={a.id} className="month-ev allday" style={{ '--ev': colorOf(a.color) } as React.CSSProperties} onClick={() => onOpen(a)}>
                  {a.title}
                </button>
              ))}
          </div>
        ))}
      </div>
      <div className="tg-body" ref={scroller}>
        <div className="tg-hours">
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} style={{ height: HOUR_PX }}>
              {h ? `${String(h).padStart(2, '0')}:00` : ''}
            </div>
          ))}
        </div>
        {cols.map((d) => (
          <div
            key={d.toISOString()}
            className="tg-col"
            style={{ height: 24 * HOUR_PX }}
            onClick={(e) => {
              if (e.target !== e.currentTarget) return;
              const r = e.currentTarget.getBoundingClientRect();
              const t = at(d, e.clientY - r.top);
              t.setMinutes(Math.floor(t.getMinutes() / 30) * 30);
              onNew(t);
            }}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const g = dragging.current;
              if (!g) return;
              const r = e.currentTarget.getBoundingClientRect();
              onMove(g.a, at(d, e.clientY - r.top - g.offset));
              dragging.current = null;
            }}
          >
            {layout(byDay(items, d), d).map((o) => (
              <button
                key={o.a.id}
                draggable
                onDragStart={(e) => (dragging.current = { a: o.a, offset: e.clientY - e.currentTarget.getBoundingClientRect().top })}
                className="tg-ev"
                style={{ top: o.top, height: o.height, left: `${(o.col / o.cols) * 100}%`, width: `calc(${100 / o.cols}% - 4px)`, '--ev': colorOf(o.a.color) } as React.CSSProperties}
                onClick={() => onOpen(o.a)}
                title={o.a.title}
              >
                <b>{o.a.title}</b>
                <span>
                  {fmt(new Date(o.a.starts_at), { hour: '2-digit', minute: '2-digit' })}–{fmt(new Date(o.a.ends_at), { hour: '2-digit', minute: '2-digit' })}
                  {o.a.location && ` · ${o.a.location}`}
                </span>
              </button>
            ))}
            {sameDay(d, now) && <div className="tg-now" style={{ top: ((now.getTime() - startOfDay(now).getTime()) / 3600000) * HOUR_PX }} />}
          </div>
        ))}
      </div>
    </div>
  );
}
