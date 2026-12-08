import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { RELOAD_EVENT } from '../assistant/AssistantContext';
import { api, cached, dt } from '../lib/api';

type Folder = 'inbox' | 'sent';
interface Row {
  id: number;
  from_name: string | null;
  from_addr: string | null;
  to_addr: string | null;
  subject: string | null;
  date: string;
  snippet: string | null;
  seen: number;
  has_attachments: number;
}
interface Full extends Row {
  cc: string | null;
  body_text: string | null;
  body_html: string | null;
  attachments: Array<{ name: string; size: number }>;
}
interface Draft {
  to: string;
  cc: string;
  subject: string;
  body: string;
  replyTo?: number;
}

const quote = (m: Full) => `\n\n\nIl ${dt(m.date)} ${m.from_name || m.from_addr} ha scritto:\n${(m.body_text ?? '').split('\n').map((l) => `> ${l}`).join('\n')}`;

/** Posta della casella configurata: legge via IMAP, invia via SMTP. */
export default function Mail() {
  const [folder, setFolder] = useState<Folder>('inbox');
  const [rows, setRows] = useState<Row[]>(() => cached<{ emails: Row[] }>('/mail?folder=inbox&q=')?.emails ?? []);
  const [info, setInfo] = useState({ configured: true, lastSync: '' });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Full | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [msg, setMsg] = useState('');
  const [syncing, setSyncing] = useState(false);

  const load = useCallback(
    () =>
      api<{ configured: boolean; lastSync: string; emails: Row[] }>(`/mail?folder=${folder}&q=${encodeURIComponent(q)}`)
        .then((r) => {
          setRows(r.emails);
          setInfo({ configured: r.configured, lastSync: r.lastSync });
        })
        .catch(() => undefined),
    [folder, q],
  );
  useEffect(() => {
    void load();
    const id = setInterval(load, 30000);
    addEventListener(RELOAD_EVENT, load);
    return () => {
      clearInterval(id);
      removeEventListener(RELOAD_EVENT, load);
    };
  }, [load]);

  const sync = async () => {
    setSyncing(true);
    setMsg('');
    try {
      const r = await api<{ count: number }>('/mail/sync', { body: {} });
      setMsg(`Casella aggiornata (${r.count} messaggi controllati).`);
      void load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setSyncing(false);
    }
  };
  const read = async (id: number) => {
    setOpen(await api<Full>(`/mail/${id}`));
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, seen: 1 } : r)));
  };
  const send = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!draft) return;
    try {
      await api('/mail/send', { body: draft });
      setDraft(null);
      setMsg('Email inviata.');
      if (folder === 'sent') void load();
    } catch (e2) {
      setMsg((e2 as Error).message);
    }
  };

  return (
    <div className={`mail ${open ? 'mail-open' : ''}`}>
      <aside className="mail-side">
        <button className="btn" onClick={() => setDraft({ to: '', cc: '', subject: '', body: '' })}>
          ✎ Scrivi
        </button>
        {(['inbox', 'sent'] as Folder[]).map((f) => (
          <button
            key={f}
            className={`mail-folder ${folder === f ? 'sel' : ''}`}
            onClick={() => {
              setFolder(f);
              setOpen(null);
            }}
          >
            {f === 'inbox' ? 'Posta in arrivo' : 'Inviata'}
            {f === 'inbox' && rows.some((r) => !r.seen) && folder === 'inbox' && <span className="badge">{rows.filter((r) => !r.seen).length}</span>}
          </button>
        ))}
        <button className="btn-ghost" onClick={sync} disabled={syncing || !info.configured}>
          {syncing ? 'Sincronizzo…' : '⟳ Sincronizza'}
        </button>
        <p className="muted">Ultimo aggiornamento: {info.lastSync ? dt(info.lastSync) : 'mai'}</p>
      </aside>
      <section className="mail-list">
        <input placeholder="Cerca nella posta" value={q} onChange={(e) => setQ(e.target.value)} />
        {!info.configured && (
          <div className="note">
            Casella non collegata. Inserisci i dati IMAP (o SMTP) in <Link to="/impostazioni">Impostazioni</Link>.
          </div>
        )}
        {msg && <div className="note">{msg}</div>}
        {rows.map((r) => (
          <button key={r.id} className={`mail-row ${r.seen ? '' : 'unread'} ${open?.id === r.id ? 'sel' : ''}`} onClick={() => void read(r.id)}>
            <span className="mail-from">{folder === 'sent' ? `A: ${r.to_addr}` : r.from_name || r.from_addr}</span>
            <span className="mail-subj">
              <b>{r.subject || '(nessun oggetto)'}</b> <span className="muted">— {r.snippet}</span>
            </span>
            <span className="muted mail-date">
              {r.has_attachments ? '📎 ' : ''}
              {dt(r.date)}
            </span>
          </button>
        ))}
        {!rows.length && info.configured && <p className="muted">Nessun messaggio. Premi Sincronizza per scaricare la posta.</p>}
      </section>
      <section className="mail-read">
        {open ? (
          <>
            <button className="icon-btn mail-back" onClick={() => setOpen(null)}>
              ‹
            </button>
            <h2>{open.subject || '(nessun oggetto)'}</h2>
            <p className="muted">
              Da <b>{open.from_name || open.from_addr}</b> {open.from_name && `<${open.from_addr}>`}
              <br />A {open.to_addr}
              {open.cc && <> · Cc {open.cc}</>}
              <br />
              {dt(open.date)}
            </p>
            <div className="row">
              <button
                className="btn-ghost"
                onClick={() => setDraft({ to: open.from_addr ?? '', cc: '', subject: open.subject?.startsWith('Re:') ? open.subject : `Re: ${open.subject ?? ''}`, body: quote(open), replyTo: open.id })}
              >
                ↩ Rispondi
              </button>
              <button className="btn-ghost" onClick={() => setDraft({ to: '', cc: '', subject: `Fwd: ${open.subject ?? ''}`, body: quote(open) })}>
                ↪ Inoltra
              </button>
            </div>
            {open.body_html ? (
              <iframe className="mail-body" sandbox="" srcDoc={open.body_html} title="Contenuto email" />
            ) : (
              <pre className="mail-body mail-text">{open.body_text}</pre>
            )}
            {open.attachments.length > 0 && (
              <p className="muted">
                Allegati: {open.attachments.map((a) => `${a.name} (${Math.ceil(a.size / 1024)} KB)`).join(', ')}
              </p>
            )}
          </>
        ) : (
          <div className="empty muted">Seleziona un messaggio</div>
        )}
      </section>

      {draft && (
        <div className="modal-bg" onMouseDown={(e) => e.target === e.currentTarget && setDraft(null)}>
          <form className="modal card" onSubmit={send}>
            <button type="button" className="side-close" onClick={() => setDraft(null)}>
              ×
            </button>
            <h2>{draft.replyTo ? 'Rispondi' : 'Nuovo messaggio'}</h2>
            <input placeholder="A" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} required />
            <input placeholder="Cc" value={draft.cc} onChange={(e) => setDraft({ ...draft, cc: e.target.value })} />
            <input placeholder="Oggetto" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} />
            <textarea rows={12} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} required autoFocus />
            <div className="modal-actions">
              <span style={{ flex: 1 }} />
              <button className="btn">Invia</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
