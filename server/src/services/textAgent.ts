import type { DB } from '../store/index.js';
import { config } from '../config.js';
import { buildInstructions, toolsFor, type Channel } from './assistant.js';
import { CREDIT_COST, consumeCredits } from './billing.js';
import { customLlm, openaiFor } from './openai.js';
import { getSettings } from './settings.js';
import { runTool } from './tools.js';
import { reason } from './brain.js';

type Msg = { role: 'system' | 'user' | 'assistant' | 'tool'; content: string; tool_call_id?: string; tool_calls?: any[] };

async function textClient(db: DB, userId: number, preferCustom: boolean) {
  const s = await getSettings(db, userId);
  const custom = preferCustom && s.engine.mode === 'pro' ? customLlm(s) : null;
  return custom ?? { client: openaiFor(s), model: config.searchModel };
}

/** Agente testuale con strumenti (WhatsApp, compiti Pro): ragiona con il cervello scelto in Impostazioni. */
export async function runTextAgent(db: DB, userId: number, channel: Channel, history: Msg[], extra = '', counterpart?: string) {
  if (!(await consumeCredits(db, userId, CREDIT_COST.text_reply, `Risposta ${channel}`))) throw new Error('Crediti AI esauriti');
  const s = await getSettings(db, userId);
  const { text } = await reason(s, {
    instructions: buildInstructions(channel, s, extra),
    input: history.filter((m): m is Msg & { role: 'user' | 'assistant' } => m.role === 'user' || m.role === 'assistant').map((m) => ({ role: m.role, content: m.content })),
    tools: toolsFor(channel, s),
    onTool: (name, args) => runTool(db, userId, name, args, channel, counterpart),
  });
  return text || 'Ho bisogno di un momento in più, ti ricontatto a breve.';
}

export async function summarize(db: DB, userId: number, transcript: string) {
  await consumeCredits(db, userId, CREDIT_COST.summary, 'Riassunto telefonata');
  const { client, model } = await textClient(db, userId, false);
  const r = await client.chat.completions.create({
    model,
    messages: [
      { role: 'system', content: 'Riassumi la telefonata in italiano in 3-5 righe: chi ha chiamato, motivo, cosa è stato deciso, azioni da fare.' },
      { role: 'user', content: transcript.slice(0, 20000) },
    ],
  });
  return r.choices[0].message.content ?? '';
}

/** Esegue un compito delegato in Modalità Pro: il tuo LLM, o Codex per il codice. */
export async function runTask(db: DB, task: { id: number; user_id: number; kind: string; prompt: string }) {
  const s = await getSettings(db, task.user_id);
  if (task.kind === 'codice' && s.engine.codexEnabled) {
    const r = await openaiFor(s).responses.create({ model: s.engine.codexModel || config.codexModel, input: task.prompt });
    return r.output_text;
  }
  const { client, model } = await textClient(db, task.user_id, true);
  const r = await client.chat.completions.create({
    model,
    messages: [
      { role: 'system', content: `Sei il motore di lavoro di ${s.profile.assistantName}. Completa il compito in modo accurato e completo, in italiano.` },
      { role: 'user', content: task.prompt },
    ],
  });
  return r.choices[0].message.content ?? '';
}
