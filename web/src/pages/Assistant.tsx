import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import HoloAvatar, { type AvatarControls, type AvatarState } from '../avatar/HoloAvatar';
import PortraitAvatar from '../avatar/PortraitAvatar';
import { RealtimeVoice, type VoiceStatus } from '../voice/realtime';
import { WakeWord, wakeWordSupported } from '../voice/wakeword';
import { useAuth } from '../lib/auth';
import { api, dt } from '../lib/api';

type Panel = 'nessuno' | 'agenda' | 'messaggi' | 'compiti';
interface Line {
  id: number;
  role: 'user' | 'assistant';
  text: string;
}

/** Dove si sposta l'avatar e dove guarda quando si apre un pannello. */
const LAYOUT: Record<Panel, { cls: string; look: { x: number; y: number } }> = {
  nessuno: { cls: 'pos-center', look: { x: 0, y: 0 } },
  agenda: { cls: 'pos-left', look: { x: 0.8, y: -0.1 } },
  messaggi: { cls: 'pos-right', look: { x: -0.8, y: -0.1 } },
  compiti: { cls: 'pos-top', look: { x: 0, y: -0.6 } },
};

const STATUS_TEXT: Record<VoiceStatus, string> = {
  off: '',
  connecting: 'Mi collego…',
  ready: 'Ti ascolto',
  listening: 'Ti ascolto…',
  thinking: 'Ci penso…',
  speaking: '',
};

export default function Assistant() {
  const { me, refresh } = useAuth();
  const name = me!.profile.assistantName;
  const wake = me!.profile.wakeWord || 'david';
  const [panel, setPanel] = useState<Panel>('nessuno');
  const [status, setStatus] = useState<VoiceStatus>('off');
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState('');
  const [wakeOn, setWakeOn] = useState(() => localStorage.getItem('david_wake') !== 'off');
  const [text, setText] = useState('');
  const [reload, setReload] = useState(0);
  const [avatarOk, setAvatarOk] = useState(true);
  const controls = useRef<AvatarControls>({ state: 'sleeping', look: { x: 0, y: 0 }, smile: 0, lipsync: null });
  const mouse = useRef({ x: 0, y: 0, at: 0 });
  const lineId = useRef(0);

  const voice = useMemo(
    () =>
      new RealtimeVoice({
        status: setStatus,
        transcript: (role, t, final) =>
          setLines((ls) => {
            const last = ls[ls.length - 1];
            if (last && last.role === role && role === 'assistant' && (!final || last.text.length <= t.length) && last.id === lineId.current)
              return [...ls.slice(0, -1), { ...last, text: t }];
            lineId.current++;
            return [...ls.slice(-7), { id: lineId.current, role, text: t }];
          }),
        panel: (p) => setPanel((['agenda', 'messaggi', 'compiti'].includes(p) ? p : 'nessuno') as Panel),
        toolDone: () => setReload((r) => r + 1),
        error: setError,
        minutes: () => void refresh(),
      }),
    [refresh],
  );

  useEffect(() => () => voice.disconnect(), [voice]);

  const start = useCallback(
    (first?: string) => {
      setError('');
      controls.current.smile = 0.6;
      setTimeout(() => (controls.current.smile = 0), 1500);
      void voice.connect(first || undefined);
    },
    [voice],
  );

  // Parola di attivazione: attiva solo quando la voce è spenta (così non si sovrappone al microfono della conversazione).
  useEffect(() => {
    localStorage.setItem('david_wake', wakeOn ? 'on' : 'off');
    if (!wakeOn || status !== 'off') return;
    const w = new WakeWord(wake, (rest) => start(rest));
    w.start();
    return () => w.stop();
  }, [wakeOn, status, wake, start]);

  // Stato e sguardo dell'avatar
  useEffect(() => {
    const map: Record<VoiceStatus, AvatarState> = {
      off: 'idle',
      connecting: 'thinking',
      ready: 'listening',
      listening: 'listening',
      thinking: 'thinking',
      speaking: 'speaking',
    };
    controls.current.state = map[status];
    controls.current.lipsync = voice.lipsync;
  }, [status, voice]);

  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      mouse.current = { x: (e.clientX / innerWidth) * 2 - 1, y: -((e.clientY / innerHeight) * 2 - 1), at: Date.now() };
    };
    addEventListener('pointermove', onMove);
    const id = setInterval(() => {
      const base = LAYOUT[panel].look;
      const recent = Date.now() - mouse.current.at < 3000 && panel === 'nessuno';
      controls.current.look = recent ? { x: mouse.current.x * 0.6, y: mouse.current.y * 0.5 } : base;
      controls.current.lipsync = voice.lipsync;
    }, 100);
    return () => {
      removeEventListener('pointermove', onMove);
      clearInterval(id);
    };
  }, [panel, voice]);

  const talk = () => (voice.connected ? (status === 'speaking' ? voice.interrupt() : voice.disconnect()) : start());
  const sendText = (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim()) return;
    if (voice.connected) voice.sendText(text.trim());
    else start(text.trim());
    setText('');
  };

  const hint =
    status === 'off'
      ? wakeOn && wakeWordSupported
        ? `Di’ «${wake.charAt(0).toUpperCase() + wake.slice(1)}» oppure premi Parla`
        : 'Premi Parla'
      : STATUS_TEXT[status];

  return (
    <div className={`stage panel-${panel}`}>
      <div className="stage-grid" />
      <div className={`holo ${LAYOUT[panel].cls} holo-${status}`}>
        {!avatarOk ? (
          <div className="holo-fallback" />
        ) : me!.profile.avatarStyle === '3d' ? (
          <HoloAvatar controls={controls} modelUrl={me!.profile.avatarUrl} onLoaded={setAvatarOk} />
        ) : (
          <PortraitAvatar controls={controls} onLoaded={setAvatarOk} />
        )}
        <div className="holo-scan" />
        <div className="holo-base" />
      </div>

      <div className="transcript">
        {lines.map((l) => (
          <div key={l.id} className={`bubble bubble-${l.role}`}>
            {l.text}
          </div>
        ))}
      </div>

      <div className="dock">
        <div className="dock-panels">
          {(['agenda', 'messaggi', 'compiti'] as Panel[]).map((p) => (
            <button key={p} className={`chip ${panel === p ? 'chip-on' : ''}`} onClick={() => setPanel(panel === p ? 'nessuno' : p)}>
              {p.charAt(0).toUpperCase() + p.slice(1)}
            </button>
          ))}
          <label className="chip">
            <input type="checkbox" checked={wakeOn} onChange={(e) => setWakeOn(e.target.checked)} disabled={!wakeWordSupported} /> «{wake}»
          </label>
        </div>
        <button className={`talk talk-${status}`} onClick={talk} aria-label="Parla">
          <span className="talk-ring" />
          {status === 'off' ? 'Parla' : status === 'speaking' ? 'Interrompi' : 'Chiudi'}
        </button>
        <div className="hint">{hint}</div>
        {error && <div className="alert">{error}</div>}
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
      <h2>Agenda</h2>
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
        {!rows.length && <li className="muted">Nessun compito. In Modalità Pro chiedi a David un lavoro lungo: lo esegue in background.</li>}
      </ul>
    </>
  );
}
