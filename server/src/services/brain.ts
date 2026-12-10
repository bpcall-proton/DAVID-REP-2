import OpenAI from 'openai';
import { config } from '../config.js';
import type { ToolDef } from './assistant.js';
import { customLlm, openaiFor } from './openai.js';
import type { UserSettings } from './settings.js';

/** Chi ragiona per Sofia: codex = modello OpenAI per ragionamento e agenti, luna = modello veloce, custom = il vostro LLM. */
export type Brain = 'codex' | 'luna' | 'custom';
export type BrainMessage = { role: 'user' | 'assistant'; content: string };
export interface BrainUsage {
  backend_in: number;
  backend_cached: number;
  backend_out: number;
}

export function brainOf(s: UserSettings): { kind: Brain; model: string } {
  const kind = s.engine.brain || 'codex';
  if (kind === 'custom') return { kind, model: s.engine.customLlmModel };
  if (kind === 'luna') return { kind, model: config.novaReasoningModel };
  return { kind, model: s.engine.codexModel || config.codexModel };
}

/** Il cervello scelto è configurato (chiave o indirizzo presenti)? */
export function brainReady(s: UserSettings) {
  const { kind } = brainOf(s);
  if (kind === 'custom') return Boolean(customLlm(s));
  try {
    return Boolean(codexClient(s));
  } catch {
    return false;
  }
}

function codexClient(s: UserSettings) {
  return brainOf(s).kind === 'codex' && s.engine.codexApiKey ? new OpenAI({ apiKey: s.engine.codexApiKey }) : openaiFor(s);
}

/**
 * Ragiona con gli strumenti fino alla risposta finale.
 * codex/luna usano la Responses API; il vostro LLM la Chat Completions compatibile OpenAI (vLLM, Ollama…).
 */
export async function reason(
  s: UserSettings,
  opts: { instructions: string; input: BrainMessage[]; tools: ToolDef[]; onTool: (name: string, args: Record<string, unknown>) => Promise<unknown>; steps?: number; timeout?: number },
): Promise<{ text: string; usage: BrainUsage }> {
  const usage: BrainUsage = { backend_in: 0, backend_cached: 0, backend_out: 0 };
  const allowed = new Set(opts.tools.map((t) => t.name));
  const call = async (name: string, raw: string) => {
    try {
      if (!allowed.has(name)) throw new Error('Strumento non autorizzato');
      return (await opts.onTool(name, JSON.parse(raw || '{}'))) ?? null;
    } catch (e) {
      return { error: (e as Error).message };
    }
  };
  const { kind, model } = brainOf(s);
  const steps = opts.steps ?? 5;

  if (kind === 'custom') {
    const llm = customLlm(s);
    if (!llm) throw new Error('Il vostro LLM non è configurato: inserisci URL e modello in Impostazioni → Motore AI.');
    const client = llm.client.withOptions({ timeout: opts.timeout ?? 28000, maxRetries: 0 });
    const tools = opts.tools.map((t) => ({ type: 'function' as const, function: { name: t.name, description: t.description, parameters: t.parameters } }));
    const messages: any[] = [{ role: 'system', content: opts.instructions }, ...opts.input];
    for (let i = 0; i < steps; i++) {
      const r = await client.chat.completions.create({ model: llm.model, messages, tools: tools.length ? tools : undefined });
      usage.backend_in += r.usage?.prompt_tokens ?? 0;
      usage.backend_out += r.usage?.completion_tokens ?? 0;
      const m = r.choices[0]?.message;
      if (!m) throw new Error('Il vostro LLM non ha restituito una risposta');
      if (!m.tool_calls?.length) return { text: m.content?.trim() ?? '', usage };
      messages.push(m);
      for (const c of m.tool_calls) {
        if (c.type !== 'function') continue;
        messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(await call(c.function.name, c.function.arguments)) });
      }
    }
    return { text: '', usage };
  }

  const client = codexClient(s).withOptions({ timeout: opts.timeout ?? 28000, maxRetries: 0 });
  const tools = opts.tools.map((t) => ({ type: 'function' as const, name: t.name, description: t.description, parameters: t.parameters, strict: false }));
  const base = { model, instructions: opts.instructions, tools, reasoning: { effort: (kind === 'luna' ? 'none' : config.codexEffort) as any } };
  let r = await client.responses.create({ ...base, input: opts.input });
  for (let i = 0; ; i++) {
    const cached = r.usage?.input_tokens_details?.cached_tokens ?? 0;
    usage.backend_in += Math.max(0, (r.usage?.input_tokens ?? 0) - cached);
    usage.backend_cached += cached;
    usage.backend_out += r.usage?.output_tokens ?? 0;
    const calls = r.output.filter((o) => o.type === 'function_call');
    if (!calls.length || i >= steps - 1) return { text: calls.length ? '' : r.output_text.trim(), usage };
    const outputs = [];
    for (const c of calls) outputs.push({ type: 'function_call_output' as const, call_id: c.call_id, output: JSON.stringify(await call(c.name, c.arguments)) });
    r = await client.responses.create({ ...base, previous_response_id: r.id, input: outputs });
  }
}
