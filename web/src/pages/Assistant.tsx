import { useCallback, useEffect, useRef, useState } from 'react';
import { useAssistant, type Panel } from '../assistant/AssistantContext';
import { useAuth } from '../lib/auth';
import { api, dt } from '../lib/api';
import { Link } from 'react-router-dom';

export default function Assistant() {
  const { me } = useAuth();
  const name = me!.profile.assistantName;
  const a = useAssistant();
  const [text, setText] = useState('');
  const { panel, setPanel, status, reload } = a;

  // Su telefono: swipe verso destra per la chat, verso sinistra per tornare all'ologramma.
  const [view, setView] = useState<'holo' | 'chat'>('holo');
  const touch = useRef<{ x: number; y: number } | null>(null);
  const log = useRef<HTMLDivElement>(null);
  useEffect(() => {
    document.body.classList.toggle('chat-view', view === 'chat');
    return () => document.body.classList.remove('chat-view');
  }, [view]);
  useEffect(() => {
    log.current?.scrollTo({ top: log.current.scrollHeight, behavior: 'smooth' });
  }, [a.lines]);
  const onTouchStart = (e: React.TouchEvent) => {
    touch.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };
  const onTouchEnd = (e: React.TouchEvent) => {
    const t = touch.current;
    touch.current = null;
    if (!t) return;
    const dx = e.changedTouches[0].clientX - t.x;
    if (Math.abs(dx) < 60 || Math.abs(dx) < Math.abs(e.changedTouches[0].clientY - t.y)) return;
    setView(dx > 0 ? 'chat' : 'holo');
  };

  const sendText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    a.send(text.trim());
    setText('');
  };

  return (
    <div className={`stage panel-${panel} view-${view}`} onTouchStart={onTouchStart} onTouchEnd={onTouchEnd}>
      <div className="stage-grid" />

      <div className="transcript" ref={log}>
        {!a.lines.length && <div className="muted transcript-empty">Qui trovi quello che vi siete detti.</div>}
        {a.lines.map((l) => (
          <div key={l.id} className={`bubble bubble-${l.role}`}>
            {l.text}
          </div>
        ))}
      </div>

      <div className="view-dots">
        <button className={view === 'holo' ? 'on' : ''} onClick={() => setView('holo')} aria-label={name} />
        <button className={view === 'chat' ? 'on' : ''} onClick={() => setView('chat')} aria-label="Chat" />
      </div>

      <div className="dock">
        <div className="dock-panels">
          {(['agenda', 'messaggi', 'compiti'] as Panel[]).map((p) => (
            <button key={p} className={`chip ${panel === p ? 'chip-on' : ''}`} onClick={() => setPanel(panel === p ? 'nessuno' : p)}>
              {p.charAt(0).toUpperCase() + p.slice(1)}
            </button>
          ))}
          <label className="chip">
            <input type="checkbox" checked={a.wakeOn} onChange={(e) => a.setWakeOn(e.target.checked)} /> «{a.wake}»
          </label>
        </div>
        <button className={`talk talk-${status}`} onClick={a.talk} aria-label="Parla">
          <span className="talk-ring" />
          {status === 'off' ? 'Parla' : status === 'speaking' ? 'Interrompi' : 'Chiudi'}
        </button>
        <div className="hint">{a.hint}</div>
        {a.error && <div className="alert">{a.error}</div>}
        <form className="textbar" onSubmit={sendText}>
          <input value={text} onChange={(e) => setText(e.target.value)} placeholder={`Scrivi a ${name}…`} />
          <button className="btn">Invia</button>
        </form>
      </div>

      {panel !== 'nessuno' && (
        <aside className={`side side-${panel}`}>
          <button className="side-close" onClick={() => setPanel('nessuno')}>
            ×
          </button>
          {panel === 'agenda' && <AgendaPanel reload={reload} />}
          {panel === 'messaggi' && <MessagesPanel reload={reload} />}
          {panel === 'compiti' && <TasksPanel reload={reload} />}
        </aside>
      )}
    </div>
  );
}

function useList<T>(path: string, reload: number, every = 0) {
  const [rows, setRows] = useState<T[]>([]);
  const load = useCallback(() => api<T[]>(path).then(setRows).catch(() => undefined), [path]);
  useEffect(() => {
    void load();
    if (!every) return;
    const id = setInterval(load, every);
    return () => clearInterval(id);
  }, [load, reload, every]);
  return [rows, load] as const;
}

function AgendaPanel({ reload }: { reload: number }) {
  const [rows, load] = useList<any>('/appointments', reload);
  const [f, setF] = useState({ title: '', when: '', duration: 30, contact_name: '', contact_email: '' });
  const [err, setErr] = useState('');
  const add = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr('');
    try {
      await api('/appointments', {
        body: { title: f.title, starts_at: new Date(f.when).toISOString(), duration_minutes: f.duration, contact_name: f.contact_name, contact_email: f.contact_email },
      });
      setF({ ...f, title: '', contact_name: '', contact_email: '' });
      void load();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };
  return (
    <>
      <h2>
        Agenda <Link to="/agenda" className="muted">· apri calendario</Link>
      </h2>
      <ul className="list">
        {rows.map((a) => (
          <li key={a.id}>
            <b>{dt(a.starts_at)}</b> — {a.title}
            {a.contact_name && <span className="muted"> · {a.contact_name}</span>}
            <span className="tag">{a.source}</span>
            <button className="btn-ghost" onClick={() => api(`/appointments/${a.id}`, { method: 'DELETE' }).then(load)}>
              Cancella
            </button>
          </li>
        ))}
        {!rows.length && <li className="muted">Nessun appuntamento nei prossimi 30 giorni.</li>}
      </ul>
      <form className="form-grid" onSubmit={add}>
        <input placeholder="Titolo" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required />
        <input type="datetime-local" value={f.when} onChange={(e) => setF({ ...f, when: e.target.value })} required />
        <input type="number" min={5} step={5} value={f.duration} onChange={(e) => setF({ ...f, duration: Number(e.target.value) })} title="Durata (min)" />
        <input placeholder="Cliente" value={f.contact_name} onChange={(e) => setF({ ...f, contact_name: e.target.value })} />
        <input placeholder="Email cliente (promemoria)" type="email" value={f.contact_email} onChange={(e) => setF({ ...f, contact_email: e.target.value })} />
        <button className="btn">Aggiungi</button>
      </form>
      {err && <div className="alert">{err}</div>}
    </>
  );
}

function MessagesPanel({ reload }: { reload: number }) {
  const [rows] = useList<any>('/messages', reload, 15000);
  return (
    <>
      <h2>Messaggi e chiamate</h2>
      <ul className="list">
        {rows.map((m) => (
          <li key={m.id}>
            <span className={`tag tag-${m.channel}`}>{m.channel}</span> <b>{m.direction === 'in' ? 'Da' : 'A'}</b> {m.counterpart}{' '}
            <span className="muted">{dt(m.created_at)}</span>
            {m.subject && <div>{m.subject}</div>}
            <div className="msg-body">{m.body}</div>
          </li>
        ))}
        {!rows.length && <li className="muted">Nessun messaggio.</li>}
      </ul>
    </>
  );
}

function TasksPanel({ reload }: { reload: number }) {
  const [rows] = useList<any>('/tasks', reload, 5000);
  return (
    <>
      <h2>Compiti (Modalità Pro)</h2>
      <ul className="list">
        {rows.map((t) => (
          <li key={t.id}>
            <span className={`tag tag-${t.status}`}>{t.status}</span> <b>{t.kind}</b> — {t.prompt.slice(0, 120)}
            {t.result && <pre className="msg-body">{t.result}</pre>}
          </li>
        ))}
        {!rows.length && <li className="muted">Nessun compito. In Modalità Pro chiedi a Sofia un lavoro lungo: lo esegue in background.</li>}
      </ul>
    </>
  );
}
