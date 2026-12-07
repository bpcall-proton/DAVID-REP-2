import type { UserSettings } from './settings.js';

export type Channel = 'web' | 'telefono' | 'whatsapp';

export interface ToolDef {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

const obj = (properties: Record<string, unknown>, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
const str = (description: string) => ({ type: 'string', description });
const num = (description: string) => ({ type: 'number', description });

const ALL_TOOLS: Array<ToolDef & { channels: Channel[]; pro?: boolean }> = [
  {
    type: 'function',
    name: 'list_appointments',
    description: 'Elenca gli appuntamenti in agenda in un intervallo di date.',
    parameters: obj({ from: str('Inizio ISO 8601 (default: adesso)'), to: str('Fine ISO 8601 (default: +7 giorni)') }),
    channels: ['web', 'telefono', 'whatsapp'],
  },
  {
    type: 'function',
    name: 'find_free_slots',
    description: 'Trova orari liberi in agenda in un giorno, dentro l’orario di lavoro.',
    parameters: obj({ date: str('Giorno YYYY-MM-DD'), duration_minutes: num('Durata in minuti') }, ['date']),
    channels: ['web', 'telefono', 'whatsapp'],
  },
  {
    type: 'function',
    name: 'create_appointment',
    description: 'Crea un appuntamento. Controlla prima che l’orario sia libero.',
    parameters: obj(
      {
        title: str('Titolo'),
        starts_at: str('Inizio ISO 8601 con fuso orario'),
        duration_minutes: num('Durata in minuti (default 30)'),
        contact_name: str('Nome del cliente'),
        contact_email: str('Email del cliente per il promemoria'),
        contact_phone: str('Telefono del cliente'),
        notes: str('Note'),
      },
      ['title', 'starts_at'],
    ),
    channels: ['web', 'telefono', 'whatsapp'],
  },
  {
    type: 'function',
    name: 'update_appointment',
    description: 'Sposta o modifica un appuntamento esistente.',
    parameters: obj({ id: num('ID appuntamento'), starts_at: str('Nuovo inizio ISO 8601'), duration_minutes: num('Nuova durata'), title: str('Nuovo titolo'), notes: str('Note') }, ['id']),
    channels: ['web', 'telefono', 'whatsapp'],
  },
  {
    type: 'function',
    name: 'cancel_appointment',
    description: 'Cancella un appuntamento.',
    parameters: obj({ id: num('ID appuntamento') }, ['id']),
    channels: ['web', 'telefono', 'whatsapp'],
  },
  {
    type: 'function',
    name: 'send_email',
    description: 'Invia una email a nome del titolare.',
    parameters: obj({ to: str('Destinatario'), subject: str('Oggetto'), body: str('Testo completo') }, ['to', 'subject', 'body']),
    channels: ['web', 'whatsapp'],
  },
  {
    type: 'function',
    name: 'send_whatsapp',
    description: 'Invia un messaggio WhatsApp.',
    parameters: obj({ to: str('Numero in formato internazionale, es. 393331234567'), text: str('Testo') }, ['to', 'text']),
    channels: ['web', 'telefono'],
  },
  {
    type: 'function',
    name: 'list_messages',
    description: 'Mostra gli ultimi messaggi, email, WhatsApp e chiamate ricevute.',
    parameters: obj({ channel: str('email | whatsapp | telefono (opzionale)') }),
    channels: ['web'],
  },
  {
    type: 'function',
    name: 'web_search',
    description: 'Cerca su internet notizie e informazioni aggiornate. Riporta le fonti.',
    parameters: obj({ query: str('Cosa cercare') }, ['query']),
    channels: ['web', 'telefono', 'whatsapp'],
  },
  {
    type: 'function',
    name: 'remember',
    description:
      'Memorizza un’informazione stabile sul titolare o sui suoi contatti (preferenze, abitudini, usi, persone importanti). Usalo di tua iniziativa, senza chiedere, ogni volta che li scopri.',
    parameters: obj({ content: str('Cosa ricordare, breve, in terza persona'), kind: { type: 'string', enum: ['preferenza', 'abitudine', 'contatto', 'nota'] } }, ['content']),
    channels: ['web'],
  },
  {
    type: 'function',
    name: 'recall',
    description: 'Cerca nella memoria personale.',
    parameters: obj({ query: str('Parole chiave') }, ['query']),
    channels: ['web', 'telefono', 'whatsapp'],
  },
  {
    type: 'function',
    name: 'delegate_task',
    description:
      'Affida un compito lungo (documenti, analisi, codice) al motore Pro in background. Rispondi subito che ci stai lavorando: il risultato arriva come notifica.',
    parameters: obj({ kind: str('documento | analisi | codice'), prompt: str('Istruzioni complete del compito') }, ['kind', 'prompt']),
    channels: ['web'],
    pro: true,
  },
  {
    type: 'function',
    name: 'open_panel',
    description: 'Apre un pannello dell’interfaccia per mostrare qualcosa al titolare.',
    parameters: obj({ panel: { type: 'string', enum: ['agenda', 'messaggi', 'compiti', 'nessuno'] } }, ['panel']),
    channels: ['web'],
  },
  {
    type: 'function',
    name: 'call_contact',
    description: 'Fa una telefonata in uscita a un contatto per conto del titolare (es. fissare o confermare un appuntamento).',
    parameters: obj({ phone: str('Numero internazionale, es. +393331234567'), goal: str('Obiettivo della chiamata') }, ['phone', 'goal']),
    channels: ['web'],
  },
  {
    type: 'function',
    name: 'transfer_call',
    description: 'Passa la telefonata al titolare (solo se urgente, contatto VIP o se il chiamante lo chiede espressamente).',
    parameters: obj({ reason: str('Motivo') }, ['reason']),
    channels: ['telefono'],
  },
  {
    type: 'function',
    name: 'end_call',
    description: 'Chiude la telefonata dopo aver salutato.',
    parameters: obj({}),
    channels: ['telefono'],
  },
];

export function toolsFor(channel: Channel, settings: UserSettings): ToolDef[] {
  return ALL_TOOLS.filter((t) => t.channels.includes(channel) && (!t.pro || settings.engine.mode === 'pro')).map(
    ({ type, name, description, parameters }) => ({ type, name, description, parameters }),
  );
}

export function nowIn(tz: string, date = new Date()) {
  return new Intl.DateTimeFormat('it-IT', { timeZone: tz, dateStyle: 'full', timeStyle: 'short' }).format(date);
}

export function buildInstructions(channel: Channel, s: UserSettings, extra = ''): string {
  const p = s.profile;
  const owner = p.ownerName || 'il titolare';
  const common = [
    `Ti chiami ${p.assistantName} e sei una donna: parla sempre al femminile (es. "sono pronta", "l'ho segnata"). Lingua: ${p.language === 'it' ? 'italiano' : p.language}.`,
    `Adesso è ${nowIn(p.timezone)} (fuso ${p.timezone}). Usa sempre date ISO 8601 con questo fuso negli strumenti.`,
    `Orario di lavoro: ${p.workStart}-${p.workEnd}. Personalità: ${p.personality}`,
    'Parla in modo naturale e breve: frasi corte, niente elenchi lunghi a voce.',
    'Prima di usare uno strumento che richiede tempo, di’ una breve frase di attesa (es. "un attimo che controllo").',
    'Non inventare dati: per agenda, messaggi e notizie usa gli strumenti.',
  ];
  if (channel === 'web') {
    common.push(
      `Stai lavorando con ${owner}, il tuo titolare: sei la sua segretaria personale. Conosci le sue abitudini e impari di continuo.`,
      s.automations.learnHabits
        ? 'Quando il titolare rivela una preferenza, un’abitudine, un uso o una persona importante, salvala con remember senza chiederlo.'
        : 'Usa remember solo quando il titolare ti chiede esplicitamente di ricordare qualcosa.',
      s.automations.proactiveTips
        ? 'Sii proattiva: se vedi un’occasione utile (conflitti, tempi stretti, promemoria da mettere, cose che di solito fa) proponila tu, in una frase, senza insistere.'
        : '',
      'Quando mostri agenda, messaggi o compiti apri il pannello giusto con open_panel.',
      s.profile.confirmBeforeSend
        ? 'Prima di inviare email, WhatsApp o fare telefonate, riassumi il contenuto e chiedi conferma esplicita.'
        : 'Puoi inviare email e messaggi senza chiedere conferma quando le istruzioni sono chiare.',
    );
    if (s.engine.mode === 'pro') common.push('Per compiti lunghi o complessi usa delegate_task e non far aspettare il titolare.');
  }
  if (channel === 'telefono') {
    common.push(
      `Sei la segretaria telefonica di ${owner}. All’inizio della chiamata di’: "${p.phoneGreeting}" e specifica che sei un assistente virtuale.`,
      'Obiettivi: capire chi chiama e perché, prendere messaggi, fissare/spostare/cancellare appuntamenti, rispondere a domande semplici.',
      'Per fissare un appuntamento chiedi nome, motivo e un recapito; proponi due orari liberi; ripeti data e ora prima di confermare.',
      'Non dare mai informazioni personali del titolare o di altri clienti.',
      p.vipContacts.length ? `Contatti VIP da passare subito al titolare: ${p.vipContacts.join(', ')}.` : '',
      'Quando la conversazione è finita, saluta e usa end_call.',
    );
  }
  if (channel === 'whatsapp') {
    common.push(`Rispondi su WhatsApp per conto di ${owner} come sua segretaria virtuale. Messaggi brevi, cordiali.`);
  }
  if (extra) common.push(extra);
  return common.filter(Boolean).join('\n');
}
