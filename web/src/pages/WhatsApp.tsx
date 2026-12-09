import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { RELOAD_EVENT } from '../assistant/AssistantContext';
import { api, cached, dt } from '../lib/api';

interface Chat {
  phone: string;
  name: string | null;
  last_body: string;
  last_direction: string;
  last_at: string;
  unread: number;
}
interface Msg {
  id: number;
  direction: 'in' | 'out';
  body: string;
  status: string;
  created_at: string;
}

const label = (c: Pick<Chat, 'name' | 'phone'>) => c.name || `+${c.phone}`;

/** Chat WhatsApp Business: i messaggi arrivano dal webhook Meta e si risponde da qui. */
export default function WhatsApp() {
  const [chats, setChats] = useState<Chat[]>(() => cached<{ chats: Chat[] }>('/whatsapp/chats')?.chats ?? []);
  const [configured, setConfigured] = useState(true);
  const [params] = useSearchParams();
  const [sel, setSel] = useState<string>(() => params.get('tel')?.replace(/\D/g, '') ?? '');
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [text, setText] = useState('');
  const [q, setQ] = useState('');
  const [err, setErr] = useState('');
  const end = useRef<HTMLDivElement>(null);

  const loadChats = useCallback(
    () =>
      api<{ configured: boolean; chats: Chat[] }>('/whatsapp/chats')
        .then((r) => {
          setConfigured(r.configured);
          setChats(r.chats);
        })
        .catch(() => undefined),
    [],
  );
  const loadMsgs = useCallback(() => (sel ? api<Msg[]>(`/whatsapp/chats/${sel}`).then(setMsgs).catch(() => undefined) : Promise.resolve()), [sel]);

  useEffect(() => {
    void loadChats();
    const id = setInterval(loadChats, 5000);
    addEventListener(RELOAD_EVENT, loadChats);
    return () => {
      clearInterval(id);
      removeEventListener(RELOAD_EVENT, loadChats);
    };
  }, [loadChats]);
  useEffect(() => {
    void loadMsgs();
    const id = setInterval(loadMsgs, 4000);
    return () => clearInterval(id);
  }, [loadMsgs]);
  useEffect(() => end.current?.scrollIntoView({ block: 'end' }), [msgs.length, sel]);

  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!text.trim() || !sel) return;
    setErr('');
    try {
      await api(`/whatsapp/chats/${sel}`, { body: { text: text.trim() } });
      setText('');
      void loadMsgs();
      void loadChats();
    } catch (e2) {
      setErr((e2 as Error).message);
    }
  };
  const newChat = () => {
    const n = prompt('Numero WhatsApp con prefisso internazionale (es. +39 333 1234567)');
    const p = n?.replace(/[^\d]/g, '').replace(/^00/, '');
    if (p) {
      setSel(p);
      setMsgs([]);
    }
  };

  const current = chats.find((c) => c.phone === sel) ?? (sel ? { phone: sel, name: null } : null);
  const list = chats.filter((c) => !q || label(c).toLowerCase().includes(q.toLowerCase()) || c.phone.includes(q.replace(/[^\d]/g, '') || '§'));
  const lastIn = [...msgs].reverse().find((m) => m.direction === 'in');
  const windowClosed = sel && (!lastIn || Date.now() - new Date(`${lastIn.created_at.replace(' ', 'T')}Z`).getTime() > 24 * 3600000);

  return (
    <div className={`wa ${sel ? 'wa-open' : ''}`}>
      <aside className="wa-list">
        <div className="wa-list-head">
          <h1>WhatsApp</h1>
          <button className="btn-ghost" onClick={newChat}>
            + Nuova chat
          </button>
        </div>
        {!configured && (
          <div className="note">
            WhatsApp Business non è collegato. <Link to="/impostazioni">Configuralo nelle Impostazioni</Link>.
          </div>
        )}
        <input placeholder="Cerca chat" value={q} onChange={(e) => setQ(e.target.value)} />
        {list.map((c) => (
          <button key={c.phone} className={`wa-chat ${sel === c.phone ? 'sel' : ''}`} onClick={() => setSel(c.phone)}>
            <span className="avatar-dot">{label(c).replace('+', '').charAt(0).toUpperCase()}</span>
            <span className="wa-chat-main">
              <b>{label(c)}</b>
              <span className="muted">
                {c.last_direction === 'out' && '✓ '}
                {c.last_body.slice(0, 60)}
              </span>
            </span>
            <span className="wa-chat-meta">
              <span className="muted">{dt(c.last_at)}</span>
              {c.unread > 0 && <span className="badge">{c.unread}</span>}
            </span>
          </button>
        ))}
        {!list.length && <p className="muted">Nessuna conversazione.</p>}
      </aside>
      <section className="wa-thread">
        {current ? (
          <>
            <header className="wa-thread-head">
              <button className="icon-btn wa-back" onClick={() => setSel('')}>
                ‹
              </button>
              <b>{label(current)}</b>
              <span className="muted">+{current.phone}</span>
              <Link className="btn-ghost wa-card" to={`/contatti?tel=${current.phone}${current.name ? `&nome=${encodeURIComponent(current.name)}` : ''}`}>
                Scheda cliente
              </Link>
            </header>
            <div className="wa-msgs">
              {msgs.map((m) => (
                <div key={m.id} className={`wa-msg wa-${m.direction}`}>
                  {m.body}
                  <span className="wa-time">{dt(m.created_at)}</span>
                </div>
              ))}
              <div ref={end} />
            </div>
            {windowClosed && (
              <div className="note">Il cliente non scrive da più di 24 ore: Meta consente solo messaggi modello approvati, un testo libero potrebbe essere rifiutato.</div>
            )}
            {err && <div className="alert">{err}</div>}
            <form className="textbar wa-input" onSubmit={send}>
              <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Scrivi un messaggio" />
              <button className="btn">Invia</button>
            </form>
          </>
        ) : (
          <div className="empty muted">Seleziona una conversazione</div>
        )}
      </section>
    </div>
  );
}
