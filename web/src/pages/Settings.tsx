import { useEffect, useState } from 'react';
import { api, cached, dt } from '../lib/api';
import { useAuth } from '../lib/auth';

type S = Record<string, Record<string, any>>;
type Field = [section: string, key: string, label: string, type?: 'text' | 'password' | 'number' | 'bool' | 'textarea' | 'list' | 'select', options?: string[]];

const VOICES = ['marin', 'cedar', 'alloy', 'ash', 'ballad', 'coral', 'echo', 'sage', 'shimmer', 'verse'];

const GROUPS: Array<{ title: string; hint?: string; fields: Field[] }> = [
  {
    title: 'Profilo e assistente',
    fields: [
      ['profile', 'assistantName', 'Nome assistente'],
      ['profile', 'wakeWord', 'Parola di attivazione'],
      ['profile', 'ownerName', 'Il tuo nome'],
      ['profile', 'ownerPhone', 'Il tuo cellulare (per trasferire le chiamate urgenti)'],
      ['profile', 'timezone', 'Fuso orario'],
      ['profile', 'workStart', 'Inizio orario di lavoro'],
      ['profile', 'workEnd', 'Fine orario di lavoro'],
      ['profile', 'personality', 'Personalità', 'textarea'],
      ['profile', 'companyName', 'Nome azienda (al telefono Sofia si presenta «sono Sofia di …»)'],
      [
        'profile',
        'role',
        'Ruolo e compiti di Sofia (es. «Sei la reception del ristorante: gestisci le prenotazioni, chiedi nome, numero di persone, data, ora e recapito se il cliente non li dice, manda la conferma»)',
        'textarea',
      ],
      ['profile', 'phoneGreeting', 'Saluto telefonico (vuoto = automatico: «Buongiorno, sono Sofia di …, di cosa ha bisogno?»)', 'textarea'],
      ['profile', 'vipContacts', 'Contatti VIP (uno per riga: numeri o email da passare subito)', 'list'],
      ['profile', 'confirmBeforeSend', 'Chiedi conferma prima di inviare email e WhatsApp', 'bool'],
      ['profile', 'avatarStyle', 'Avatar: ritratto olografico o viso 3D', 'select', ['ologramma', '3d']],
      ['profile', 'avatarUrl', 'URL modello avatar 3D (GLB con blendshape ARKit o visemi Oculus, opzionale)'],
    ],
  },
  {
    title: 'Motore AI',
    hint: 'Sofia parla con GPT Realtime e risponde subito; per ragionare, scrivere mail e WhatsApp e svolgere i compiti usa il cervello scelto qui (Codex o il vostro LLM su GPU). Dopo aver salvato premi Prova nel semaforo.',
    fields: [
      ['engine', 'brain', 'Cervello di Sofia (ragionamento e compiti): codex, luna (più economico) o custom (il vostro LLM)', 'select', ['codex', 'luna', 'custom']],
      ['engine', 'codexModel', 'Modello Codex (vuoto = gpt-6.2-sol)'],
      ['engine', 'codexApiKey', 'Chiave API OpenAI per Codex (vuoto = chiave OpenAI dell’account)', 'password'],
      ['engine', 'mode', 'Modalità', 'select', ['veloce', 'pro']],
      ['engine', 'voice', 'Voce di Sofia', 'select', VOICES],
      ['engine', 'customVoiceId', 'ID voce personalizzata OpenAI (voice_…), opzionale'],
      ['engine', 'customLlmBaseUrl', 'Il tuo LLM — URL base compatibile OpenAI'],
      ['engine', 'customLlmModel', 'Il tuo LLM — modello'],
      ['engine', 'customLlmApiKey', 'Il tuo LLM — chiave API', 'password'],
      ['engine', 'codexEnabled', 'Usa Codex per i compiti di codice', 'bool'],
    ],
  },
  {
    title: 'OpenAI (GPT Live)',
    hint: 'Lascia vuoto per usare la chiave della piattaforma (consuma i tuoi minuti).',
    fields: [['integrations', 'openaiApiKey', 'Chiave API OpenAI personale', 'password']],
  },
  {
    title: 'Email (SMTP)',
    fields: [
      ['integrations', 'smtpHost', 'Server SMTP'],
      ['integrations', 'smtpPort', 'Porta', 'number'],
      ['integrations', 'smtpUser', 'Utente'],
      ['integrations', 'smtpPass', 'Password', 'password'],
      ['integrations', 'smtpFrom', 'Mittente (es. Studio Rossi <info@studio.it>)'],
    ],
  },
  {
    title: 'Email in arrivo (IMAP)',
    hint: 'Per la pagina Mail. Se lasci vuoto usa utente e password SMTP con il server imap. dello stesso dominio. Gmail: imap.gmail.com, porta 993, password per le app.',
    fields: [
      ['integrations', 'imapHost', 'Server IMAP (es. imap.gmail.com)'],
      ['integrations', 'imapPort', 'Porta', 'number'],
      ['integrations', 'imapUser', 'Utente'],
      ['integrations', 'imapPass', 'Password', 'password'],
    ],
  },
  {
    title: 'WhatsApp Business (API ufficiale Meta)',
    hint: 'Webhook da impostare su Meta: /api/webhooks/whatsapp',
    fields: [
      ['integrations', 'whatsappPhoneNumberId', 'Phone Number ID'],
      ['integrations', 'whatsappToken', 'Token di accesso', 'password'],
    ],
  },
  {
    title: 'Centralino e telefonate',
    hint: 'Chiamate in arrivo: punta il trunk SIP a sip:<project-id>@sip.api.openai.com e il webhook OpenAI a /api/webhooks/openai. Chiamate in uscita: Twilio.',
    fields: [
      ['integrations', 'sipNumber', 'Numero del centralino (E.164, es. +390212345678)'],
      ['integrations', 'twilioAccountSid', 'Twilio Account SID'],
      ['integrations', 'twilioAuthToken', 'Twilio Auth Token', 'password'],
      ['integrations', 'twilioFromNumber', 'Numero Twilio per le chiamate in uscita'],
    ],
  },
  {
    title: 'Automazioni',
    fields: [
      ['automations', 'reminder24h', 'Promemoria 24 ore prima', 'bool'],
      ['automations', 'reminder1h', 'Promemoria 1 ora prima', 'bool'],
      ['automations', 'reminderEmail', 'Promemoria via email', 'bool'],
      ['automations', 'reminderWhatsapp', 'Promemoria via WhatsApp', 'bool'],
      ['automations', 'dailyBriefing', 'Riepilogo della giornata alle 8 via email', 'bool'],
      ['automations', 'whatsappAutoReply', 'Risposta automatica ai messaggi WhatsApp', 'bool'],
      ['automations', 'callSummaryEmail', 'Riassunto di ogni telefonata via email', 'bool'],
      ['automations', 'learnHabits', 'Impara preferenze e abitudini dalle conversazioni con te (mai dalle telefonate)', 'bool'],
      ['automations', 'proactiveTips', 'Dammi consigli di sua iniziativa', 'bool'],
      ['automations', 'driveAutoBackup', 'Backup automatico giornaliero su Google Drive', 'bool'],
    ],
  },
];

export default function Settings() {
  const { refresh, me } = useAuth();
  const [s, setS] = useState<S | null>(() => cached<S>('/settings'));
  const [msg, setMsg] = useState('');
  const [calls, setCalls] = useState<any[]>(() => cached<any[]>('/calls') ?? []);
  const [memories, setMemories] = useState<any[]>(() => cached<any[]>('/memories') ?? []);

  useEffect(() => {
    void api<S>('/settings').then(setS);
    void api<any[]>('/calls').then(setCalls);
    void api<any[]>('/memories').then(setMemories);
  }, []);

  if (!s) return <div className="page">Caricamento…</div>;
  const set = (sec: string, key: string, v: unknown) => setS({ ...s, [sec]: { ...s[sec], [key]: v } });

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      setS(await api<S>('/settings', { method: 'PUT', body: s }));
      await refresh();
      setMsg('Impostazioni salvate.');
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  const input = ([sec, key, label, type = 'text', options]: Field) => {
    const v = s[sec][key];
    const id = `${sec}.${key}`;
    if (type === 'bool')
      return (
        <label key={id} className="row">
          <input type="checkbox" checked={Boolean(v)} onChange={(e) => set(sec, key, e.target.checked)} /> {label}
        </label>
      );
    return (
      <label key={id}>
        {label}
        {type === 'textarea' ? (
          <textarea value={v} onChange={(e) => set(sec, key, e.target.value)} rows={3} />
        ) : type === 'list' ? (
          <textarea value={(v as string[]).join('\n')} onChange={(e) => set(sec, key, e.target.value.split('\n').map((x) => x.trim()).filter(Boolean))} rows={3} />
        ) : type === 'select' ? (
          <select value={v} onChange={(e) => set(sec, key, e.target.value)}>
            {options!.map((o) => (
              <option key={o}>{o}</option>
            ))}
          </select>
        ) : (
          <input
            type={type}
            value={v}
            autoComplete="off"
            onFocus={(e) => type === 'password' && e.target.value.startsWith('•') && set(sec, key, '')}
            onChange={(e) => set(sec, key, type === 'number' ? Number(e.target.value) : e.target.value)}
          />
        )}
      </label>
    );
  };

  return (
    <div className="page">
      <h1>Impostazioni</h1>
      <form onSubmit={save} className="settings">
        {GROUPS.map((g) => {
          const managed = g.title === 'OpenAI (GPT Live)' && Boolean(s.integrations.adminOpenaiKey);
          return (
            <section key={g.title} className="card">
              <h2>{g.title}</h2>
              {managed ? <p className="muted">La chiave OpenAI è assegnata dall'amministratore: non devi inserirne una.</p> : g.hint && <p className="muted">{g.hint}</p>}
              {!managed && <div className="form-grid">{g.fields.map(input)}</div>}
            </section>
          );
        })}
        <div className="savebar">
          {msg && <span>{msg}</span>}
          <button className="btn">Salva</button>
        </div>
      </form>

      <Connections />

      <DriveBackup />

      <section className="card">
        <h2>Telefonate recenti</h2>
        <ul className="list">
          {calls.map((c) => (
            <li key={c.id}>
              <span className="tag">{c.direction === 'in' ? 'in arrivo' : 'in uscita'}</span> {c.direction === 'in' ? c.caller : c.callee}{' '}
              <span className="muted">
                {dt(c.started_at)} · {Math.round(c.seconds / 60)} min
              </span>
              {c.summary && <div className="msg-body">{c.summary}</div>}
            </li>
          ))}
          {!calls.length && <li className="muted">Nessuna telefonata.</li>}
        </ul>
      </section>

      <section className="card">
        <h2>Memoria di {me?.profile.assistantName || 'Sofia'}</h2>
        <p className="muted">Ciò che ha imparato su di te dalle vostre conversazioni. Puoi cancellare ogni voce.</p>
        <ul className="list">
          {memories.map((m) => (
            <li key={m.id}>
              <span className="tag">{m.kind ?? 'nota'}</span> {m.content} {m.source === 'automatica' && <span className="muted">· imparato da sola</span>}{' '}
              <button className="btn-ghost" onClick={() => api(`/memories/${m.id}`, { method: 'DELETE' }).then(() => setMemories((ms) => ms.filter((x) => x.id !== m.id)))}>
                ✕
              </button>
            </li>
          ))}
          {!memories.length && <li className="muted">Nessun ricordo salvato.</li>}
        </ul>
        {memories.length > 0 && (
          <button className="btn-ghost" onClick={() => confirm('Cancellare tutta la memoria?') && api('/memories', { method: 'DELETE' }).then(() => setMemories([]))}>
            Cancella tutta la memoria
          </button>
        )}
      </section>
    </div>
  );
}

type DriveStatus = { available: boolean; connected: boolean; email: string; lastBackup: string; auto: boolean };
type BackupFile = { id: string; name: string; createdTime: string; size?: string };

function DriveBackup() {
  const [st, setSt] = useState<DriveStatus | null>(null);
  const [files, setFiles] = useState<BackupFile[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(() => {
    const esito = new URLSearchParams(location.search).get('drive');
    return esito === 'ok' ? 'Google Drive collegato.' : esito === 'errore' ? 'Collegamento a Google Drive non riuscito.' : '';
  });

  const load = async () => {
    const s = await api<DriveStatus>('/drive/status');
    setSt(s);
    if (s.connected) setFiles(await api<BackupFile[]>('/drive/backups').catch(() => []));
  };
  useEffect(() => {
    void load();
  }, []);

  const run = async (f: () => Promise<string>) => {
    setBusy(true);
    setMsg('');
    try {
      setMsg(await f());
      await load();
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const connect = () => run(async () => {
    location.href = (await api<{ url: string }>('/drive/connect', { method: 'POST' })).url;
    return 'Apro Google…';
  });
  const backup = () => run(async () => {
    await api('/drive/backup', { method: 'POST' });
    return 'Backup salvato su Google Drive.';
  });
  const restore = (f: BackupFile) =>
    confirm(`Ripristinare il backup del ${dt(f.createdTime)}? Appuntamenti, memoria, telefonate, messaggi e compiti attuali verranno sostituiti.`) &&
    run(async () => {
      const r = await api<Record<string, number>>('/drive/restore', { method: 'POST', body: { fileId: f.id } });
      return `Ripristinati ${r.appointments} appuntamenti, ${r.memories} ricordi, ${r.calls} telefonate, ${r.messages} messaggi.`;
    });
  const disconnect = () => confirm('Scollegare Google Drive? I backup già salvati restano nel tuo Drive.') && run(async () => {
    await api('/drive', { method: 'DELETE' });
    setFiles([]);
    return 'Google Drive scollegato.';
  });

  if (!st) return null;
  return (
    <section className="card">
      <h2>Google Drive (backup)</h2>
      <p className="muted">
        I tuoi dati personali (appuntamenti, memoria, telefonate, messaggi WhatsApp, compiti) vengono salvati nella cartella «David - Backup» del tuo Google Drive.
        David vede solo i file che crea lui. Vengono tenuti gli ultimi 14 backup.
      </p>
      {!st.available && <p className="muted">Non ancora attivo sulla piattaforma: l’amministratore deve impostare GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET.</p>}
      {st.available && !st.connected && (
        <button className="btn" disabled={busy} onClick={connect}>
          Collega Google Drive
        </button>
      )}
      {st.connected && (
        <>
          <p>
            Collegato a <b>{st.email || 'Google Drive'}</b> · ultimo backup: {st.lastBackup ? dt(st.lastBackup) : 'mai'}
            {!st.auto && <span className="muted"> · backup automatico spento</span>}
          </p>
          <div className="row">
            <button className="btn" disabled={busy} onClick={backup}>
              Backup ora
            </button>
            <button className="btn-ghost" disabled={busy} onClick={disconnect}>
              Scollega
            </button>
          </div>
          <ul className="list">
            {files.map((f) => (
              <li key={f.id}>
                {dt(f.createdTime)} <span className="muted">· {f.size ? `${Math.max(1, Math.round(Number(f.size) / 1024))} KB` : ''}</span>{' '}
                <button className="btn-ghost" disabled={busy} onClick={() => restore(f)}>
                  Ripristina
                </button>
              </li>
            ))}
            {!files.length && <li className="muted">Nessun backup ancora.</li>}
          </ul>
        </>
      )}
      {msg && <p>{msg}</p>}
    </section>
  );
}

type Target = 'mail' | 'whatsapp' | 'openai' | 'brain';
type Check = { state: 'off' | 'todo' | 'ok' | 'ko'; detail: string };
const TARGETS: Array<[Target, string, string]> = [
  ['mail', 'Email', 'Destinatario (vuoto = la tua email)'],
  ['whatsapp', 'WhatsApp', 'Numero (vuoto = il tuo cellulare)'],
  ['openai', 'OpenAI', ''],
  ['brain', 'Cervello (Codex o vostro LLM)', ''],
];
const LIGHT = { off: '#e5484d', todo: '#f5a524', ok: '#30a46c', ko: '#e5484d' };

/** Semaforo dei collegamenti: rosso = non configurato o prova fallita, giallo = da provare, verde = prova riuscita. */
function Connections() {
  const [checks, setChecks] = useState<Record<Target, Check> | null>(null);
  const [to, setTo] = useState<Record<Target, string>>({ mail: '', whatsapp: '', openai: '', brain: '' });
  const [busy, setBusy] = useState<Target | null>(null);

  useEffect(() => {
    void api<Record<Target, boolean>>('/integrations/status').then((st) =>
      setChecks(Object.fromEntries(TARGETS.map(([t]) => [t, st[t] ? { state: 'todo', detail: 'Configurato: premi Prova' } : { state: 'off', detail: 'Non configurato' }])) as Record<Target, Check>),
    );
  }, []);

  const test = async (t: Target) => {
    setBusy(t);
    try {
      const r = await api<{ detail: string }>('/integrations/test', { method: 'POST', body: { target: t, to: to[t] || undefined } });
      setChecks((c) => ({ ...c!, [t]: { state: 'ok', detail: r.detail } }));
    } catch (e) {
      setChecks((c) => ({ ...c!, [t]: { state: 'ko', detail: (e as Error).message } }));
    } finally {
      setBusy(null);
    }
  };

  if (!checks) return null;
  return (
    <section className="card">
      <h2>Verifica collegamenti</h2>
      <p className="muted">Salva le impostazioni, poi premi Prova: Email e WhatsApp inviano un messaggio di prova, OpenAI controlla la chiave, Cervello fa rispondere il modello e misura quanto ci mette.</p>
      <ul className="list">
        {TARGETS.map(([t, label, placeholder]) => (
          <li key={t} className="row">
            <span title={checks[t].state} style={{ width: 14, height: 14, borderRadius: '50%', flexShrink: 0, background: LIGHT[checks[t].state], boxShadow: `0 0 8px ${LIGHT[checks[t].state]}` }} />
            <b>{label}</b> <span className="muted">{checks[t].detail}</span>
            {placeholder && <input placeholder={placeholder} value={to[t]} onChange={(e) => setTo({ ...to, [t]: e.target.value })} style={{ marginLeft: 'auto', maxWidth: 240 }} />}
            <button className="btn" style={placeholder ? undefined : { marginLeft: 'auto' }} disabled={busy !== null || checks[t].state === 'off'} onClick={() => test(t)}>
              {busy === t ? 'Prova…' : 'Prova'}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
