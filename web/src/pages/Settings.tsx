import { useEffect, useState } from 'react';
import { api, dt } from '../lib/api';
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
      ['profile', 'phoneGreeting', 'Saluto telefonico', 'textarea'],
      ['profile', 'vipContacts', 'Contatti VIP (uno per riga: numeri o email da passare subito)', 'list'],
      ['profile', 'confirmBeforeSend', 'Chiedi conferma prima di inviare email e WhatsApp', 'bool'],
      ['profile', 'avatarStyle', 'Avatar: ritratto olografico o viso 3D', 'select', ['ologramma', '3d']],
      ['profile', 'avatarUrl', 'URL modello avatar 3D (GLB con blendshape ARKit o visemi Oculus, opzionale)'],
    ],
  },
  {
    title: 'Motore AI',
    hint: 'Veloce: solo GPT Realtime (voce Luna/Marin) — minima latenza. Pro: GPT Realtime parla con te, i compiti lunghi vanno in background al tuo LLM + Codex.',
    fields: [
      ['engine', 'mode', 'Modalità', 'select', ['veloce', 'pro']],
      ['engine', 'voice', 'Voce GPT Realtime', 'select', VOICES],
      ['engine', 'customVoiceId', 'ID voce personalizzata OpenAI (es. Luna), opzionale'],
      ['engine', 'customLlmBaseUrl', 'Il tuo LLM — URL base compatibile OpenAI'],
      ['engine', 'customLlmModel', 'Il tuo LLM — modello'],
      ['engine', 'customLlmApiKey', 'Il tuo LLM — chiave API', 'password'],
      ['engine', 'codexEnabled', 'Usa Codex per i compiti di codice', 'bool'],
      ['engine', 'codexModel', 'Modello Codex'],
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
    ],
  },
];

export default function Settings() {
  const { refresh, me } = useAuth();
  const [s, setS] = useState<S | null>(null);
  const [msg, setMsg] = useState('');
  const [calls, setCalls] = useState<any[]>([]);
  const [memories, setMemories] = useState<any[]>([]);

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
        {GROUPS.map((g) => (
          <section key={g.title} className="card">
            <h2>{g.title}</h2>
            {g.hint && <p className="muted">{g.hint}</p>}
            <div className="form-grid">{g.fields.map(input)}</div>
          </section>
        ))}
        <div className="savebar">
          {msg && <span>{msg}</span>}
          <button className="btn">Salva</button>
        </div>
      </form>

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
