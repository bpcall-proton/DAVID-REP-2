import { config } from '../config.js';
import type { DB } from '../store/index.js';
import { buildInstructions, toolsFor, type ToolDef } from './assistant.js';
import { reason } from './brain.js';
import { getSettings, type UserSettings } from './settings.js';
import { runTool } from './tools.js';

export const novaExpression = 'Parla come una donna vera: tono caldo, sorridente, vivo, ritmo variabile, pause naturali, enfasi sulle parole importanti. Sii spontanea e affettuosa senza esagerare. Una battuta leggera o una risata naturale solo quando appropriata; mai davanti a dolore, urgenze o problemi seri. Niente voce da centralino, niente teatralità. Rispondi nella lingua effettivamente parlata dal titolare.';
export function novaSession(s: UserSettings) {
  return {
    type: 'realtime' as const, model: config.novaRealtimeModel,
    instructions: `Sei ${s.profile.assistantName}. ${novaExpression} Non rispondere autonomamente: il server (Codex o il vostro LLM) prepara ogni risposta. Pronuncia il testo autorizzato senza aggiungere fatti o conferme.`,
    output_modalities: ['audio'],
    audio: { input: { noise_reduction: { type: 'near_field' }, transcription: { model: config.novaTranscribeModel }, turn_detection: { type: 'server_vad', threshold: 0.67, prefix_padding_ms: 420, silence_duration_ms: 850, create_response: false, interrupt_response: false } }, output: { voice: config.novaVoice } },
    tools: [], tool_choice: 'none',
  };
}
export const askLunaTool: ToolDef = {
  type: 'function',
  name: 'ask_luna',
  description: 'Passa al cervello di Sofia (Codex o il vostro LLM), il modello che ragiona, una richiesta complessa in più passaggi (organizzare più impegni, confrontare opzioni, preparare un testo). Per le richieste semplici usa direttamente gli altri strumenti.',
  parameters: { type: 'object', properties: { request: { type: 'string', description: 'La richiesta completa del titolare con tutti i dettagli' } }, required: ['request'] },
};

export const endConversationTool: ToolDef = {
  type: 'function',
  name: 'end_conversation',
  description: 'Chiude la conversazione vocale quando il titolare si congeda (es. «ciao», «a dopo», «basta così», «grazie, è tutto»). Prima saluta in una frase breve.',
  parameters: { type: 'object', properties: {} },
};

/** Riconoscimento a orecchio di chi parla: il titolare è chi apre la sessione, gli altri vanno presentati. */
export function speakerRules(owner: string) {
  return [
    `Il titolare è ${owner}: di norma è la voce che ti ha chiamata. Distingui le persone dalla voce (timbro, età, tono).`,
    'Se senti una voce diversa da quella del titolare che ti parla da vicino, non presumere che sia lui. Se il titolare ti presenta qualcuno («questa è mia figlia Giulia»), salutalo per nome, ricorda per tutta la conversazione chi è e rivolgiti a chi sta parlando.',
    'Agenda, appuntamenti, messaggi, email, telefonate e memoria delle preferenze li usi solo su richiesta del titolare. Se lo chiede un’altra persona, chiedi conferma al titolare; non salvare come preferenze del titolare quelle degli altri.',
    'Se non sei sicura di chi stia parlando, chiedilo con naturalezza.',
  ].join('\n');
}

/** Voce diretta: gpt-realtime risponde subito e chiama gli strumenti da sola; Luna solo per i compiti complessi. */
export function directSession(s: UserSettings, knowledge: string) {
  return {
    type: 'realtime' as const,
    model: config.realtimeModel,
    instructions: [
      buildInstructions('web', s, knowledge),
      novaExpression,
      'Rispondi subito e in modo breve a ciò che il titolare ha detto davvero. Se una parola importante (nome, città, data, numero) è incerta, chiedi una conferma breve invece di indovinare.',
      'Ignora tosse, rumori, musica, TV e voci lontane: non sono richieste.',
      speakerRules(s.profile.ownerName || 'il titolare'),
      'Se il titolare all’inizio ti dice «ciao» ti sta salutando: rispondi. Se invece si congeda («ciao», «a dopo», «basta così», «grazie, è tutto»), salutalo in una frase breve e chiama end_conversation.',
      'Per agenda, messaggi, ricerche e memoria usa direttamente gli strumenti; usa ask_luna solo per richieste complesse in più passaggi. Mentre aspetti un risultato di’ una breve frase d’attesa e non inventarlo.',
    ].join('\n'),
    audio: {
      input: {
        noise_reduction: { type: 'near_field' as const },
        transcription: { model: config.transcribeModel, language: s.profile.language || 'it' },
        turn_detection: { type: 'server_vad' as const, threshold: 0.7, prefix_padding_ms: 300, silence_duration_ms: 500, create_response: true, interrupt_response: true },
      },
      output: { voice: config.novaVoice },
    },
    tools: [...toolsFor('web', s), askLunaTool, endConversationTool],
  };
}

export type NovaMessage = { role: 'user' | 'assistant'; content: string };
export async function novaReply(db: DB, userId: number, history: NovaMessage[], message: string, knowledge: string) {
  const s = await getSettings(db, userId);
  const panels: string[] = [];
  const device: Record<string, unknown>[] = [];
  const { text, usage } = await reason(s, {
    instructions: buildInstructions('web', s, knowledge) + '\n' + novaExpression + '\nNon annunciare operazioni prima di averle eseguite: restituisci solo la risposta finale da pronunciare. Non inventare risultati.',
    input: [...history.slice(-24), { role: 'user', content: message }],
    tools: toolsFor('web', s),
    onTool: async (name, args) => {
      if (name === 'open_panel') panels.push(String(args.panel ?? 'nessuno'));
      if (name === 'open_on_device') {
        device.push(args);
        return { ok: true, nota: 'Si apre sul dispositivo del titolare già compilata: deve solo toccare Invia o Chiama.' };
      }
      return runTool(db, userId, name, args, 'web');
    },
  });
  return { text: text || 'Non ho concluso tutte le verifiche. Controlliamo il risultato prima di riprovare.', usage, panels, device };
}
