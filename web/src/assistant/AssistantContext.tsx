import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import HoloAvatar, { type AvatarControls, type AvatarState } from '../avatar/HoloAvatar';
import PortraitAvatar from '../avatar/PortraitAvatar';
import { RealtimeVoice, type VoiceStatus } from '../voice/realtime';
import { WakeWord, wakeWordSupported } from '../voice/wakeword';
import { askMicOnce } from '../voice/mic';
import { useAuth } from '../lib/auth';
import { api, getServerUrl, getToken } from '../lib/api';

export type Panel = 'nessuno' | 'agenda' | 'messaggi' | 'compiti';
export interface Line {
  id: number;
  role: 'user' | 'assistant';
  text: string;
}

/** Dove si sposta l'avatar nella pagina Assistente e dove guarda quando si apre un pannello. */
export const LAYOUT: Record<Panel, { cls: string; look: { x: number; y: number } }> = {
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

/** Evento globale: i dati sono cambiati (es. Sofia ha creato un appuntamento). */
export const RELOAD_EVENT = 'david:reload';

interface AssistantApi {
  status: VoiceStatus;
  lines: Line[];
  error: string;
  hint: string;
  panel: Panel;
  setPanel: (p: Panel) => void;
  wakeOn: boolean;
  setWakeOn: (v: boolean) => void;
  wake: string;
  reload: number;
  talk: () => void;
  send: (text: string) => void;
}

const Ctx = createContext<AssistantApi>(null!);
export const useAssistant = () => useContext(Ctx);

/**
 * Voce, parola di attivazione e avatar vivono sopra le pagine:
 * cambiando pagina la conversazione e l'ascolto di «Sofia» restano attivi.
 */
export function AssistantProvider({ children }: { children: ReactNode }) {
  const { me, refresh } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const home = pathname === '/';
  const homeRef = useRef(home);
  homeRef.current = home;
  const wake = me!.profile.wakeWord || 'sofia';
  const name = me!.profile.assistantName || 'Sofia';
  const [panel, setPanel] = useState<Panel>('nessuno');
  const [status, setStatus] = useState<VoiceStatus>('off');
  const [lines, setLines] = useState<Line[]>([]);
  const [error, setError] = useState('');
  const [wakeOn, setWakeOn] = useState(() => localStorage.getItem('david_wake') !== 'off');
  const [reload, setReload] = useState(0);
  const controls = useRef<AvatarControls>({ state: 'sleeping', look: { x: 0, y: 0 }, smile: 0, lipsync: null });
  const lineId = useRef(0);
  const said = useRef<string[]>([]);

  const voice = useMemo(
    () =>
      new RealtimeVoice({
        status: setStatus,
        transcript: (role, t, final) => {
          if (final && t.trim()) said.current.push(`${role === 'user' ? 'Titolare' : name}: ${t.trim()}`);
          return setLines((ls) => {
            const last = ls[ls.length - 1];
            if (last && last.role === role && role === 'assistant' && (!final || last.text.length <= t.length) && last.id === lineId.current)
              return [...ls.slice(0, -1), { ...last, text: t }];
            lineId.current++;
            return [...ls.slice(-199), { id: lineId.current, role, text: t }];
          });
        },
        panel: (p) => {
          const target = (['agenda', 'messaggi', 'compiti'].includes(p) ? p : 'nessuno') as Panel;
          if (homeRef.current || target === 'nessuno') return setPanel(target);
          if (target === 'agenda') navigate('/agenda');
          else if (target === 'messaggi') navigate('/mail');
          else {
            setPanel(target);
            navigate('/');
          }
        },
        toolDone: () => {
          setReload((r) => r + 1);
          window.dispatchEvent(new Event(RELOAD_EVENT));
        },
        error: setError,
        minutes: () => void refresh(),
      }),
    [refresh, navigate, name],
  );

  useEffect(() => () => voice.disconnect(), [voice]);

  useEffect(() => void askMicOnce(), []);

  // A fine conversazione Sofia impara dal dialogo (preferenze, abitudini) in background.
  useEffect(() => {
    if (status !== 'off' || !said.current.length) return;
    const transcript = said.current.join('\n').slice(-50000);
    said.current = [];
    void api('/learn', { body: { transcript } }).catch(() => undefined);
  }, [status]);

  // Se si chiude l'app a conversazione aperta, quello che vi siete detti viene salvato lo stesso.
  useEffect(() => {
    const flush = () => {
      if (!said.current.length) return;
      const transcript = said.current.join('\n');
      said.current = [];
      void fetch(`${getServerUrl()}/api/learn`, {
        method: 'POST',
        keepalive: true,
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${getToken()}` },
        body: JSON.stringify({ transcript: transcript.slice(-50000) }),
      }).catch(() => undefined);
    };
    window.addEventListener('pagehide', flush);
    return () => window.removeEventListener('pagehide', flush);
  }, []);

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

  // Sguardo: segue il mouse in primo piano, guarda il pannello aperto o, da riquadro, il lavoro a sinistra.
  useEffect(() => {
    const mouse = { x: 0, y: 0, at: 0 };
    const onMove = (e: PointerEvent) => Object.assign(mouse, { x: (e.clientX / innerWidth) * 2 - 1, y: -((e.clientY / innerHeight) * 2 - 1), at: Date.now() });
    addEventListener('pointermove', onMove);
    const id = setInterval(() => {
      const recent = Date.now() - mouse.at < 3000;
      if (!home) controls.current.look = recent ? { x: (mouse.x - 0.7) * 0.6, y: mouse.y * 0.4 } : { x: -0.55, y: -0.15 };
      else controls.current.look = recent && panel === 'nessuno' ? { x: mouse.x * 0.6, y: mouse.y * 0.5 } : LAYOUT[panel].look;
      controls.current.lipsync = voice.lipsync;
    }, 100);
    return () => {
      removeEventListener('pointermove', onMove);
      clearInterval(id);
    };
  }, [panel, voice, home]);

  const talk = useCallback(() => (voice.connected ? (status === 'speaking' ? voice.interrupt() : voice.disconnect()) : start()), [voice, status, start]);
  const send = useCallback((text: string) => (voice.connected ? voice.sendText(text) : start(text)), [voice, start]);

  const hint =
    status === 'off'
      ? wakeOn && wakeWordSupported
        ? `Di’ «${wake.charAt(0).toUpperCase() + wake.slice(1)}» oppure premi Parla`
        : 'Premi Parla'
      : STATUS_TEXT[status];

  const value: AssistantApi = { status, lines, error, hint, panel, setPanel, wakeOn, setWakeOn, wake, reload, talk, send };
  return (
    <Ctx.Provider value={value}>
      {children}
      <AvatarHost controls={controls} home={home} />
    </Ctx.Provider>
  );
}

/**
 * Un solo avatar per tutta l'app. Nella pagina Assistente è grande al centro;
 * nelle altre pagine si riduce in una colonna riservata a destra (su mobile un riquadro in basso),
 * così non copre mai agenda, posta o chat.
 */
function AvatarHost({ controls, home }: { controls: React.MutableRefObject<AvatarControls>; home: boolean }) {
  const { me } = useAuth();
  const a = useAssistant();
  const [ok, setOk] = useState(true);
  const last = [...a.lines].reverse().find((l) => l.role === 'assistant');
  return (
    <>
      <div className={`holo ${home ? `holo-home ${LAYOUT[a.panel].cls}` : 'holo-mini'} holo-${a.status}`}>
        {!ok ? (
          <div className="holo-fallback" />
        ) : me!.profile.avatarStyle === '3d' ? (
          <HoloAvatar controls={controls} modelUrl={me!.profile.avatarUrl} onLoaded={setOk} />
        ) : (
          <PortraitAvatar controls={controls} onLoaded={setOk} />
        )}
        <div className="holo-scan" />
        <div className="holo-base" />
      </div>
      {!home && (
        <aside className="mini-dock">
          <button className={`talk talk-mini talk-${a.status}`} onClick={a.talk} aria-label="Parla">
            <span className="talk-ring" />
            {a.status === 'off' ? 'Parla' : a.status === 'speaking' ? 'Stop' : 'Chiudi'}
          </button>
          <div className="hint">{a.hint}</div>
          {last && a.status !== 'off' && <div className="mini-line">{last.text}</div>}
          {a.error && <div className="alert">{a.error}</div>}
          <label className="chip">
            <input type="checkbox" checked={a.wakeOn} onChange={(e) => a.setWakeOn(e.target.checked)} disabled={!wakeWordSupported} /> «{a.wake}»
          </label>
        </aside>
      )}
    </>
  );
}
