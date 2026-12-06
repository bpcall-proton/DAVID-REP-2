import OpenAI from 'openai';
import { config } from '../config.js';
import type { UserSettings } from './settings.js';

export function openaiFor(settings?: UserSettings) {
  const apiKey = settings?.integrations.openaiApiKey || config.openaiKey;
  if (!apiKey) throw new Error('Chiave OpenAI non configurata (OPENAI_API_KEY sul server o Impostazioni → Integrazioni).');
  return new OpenAI({ apiKey, webhookSecret: config.openaiWebhookSecret || null });
}

export function voiceFor(settings: UserSettings): string | { id: string } {
  return settings.engine.customVoiceId ? { id: settings.engine.customVoiceId } : settings.engine.voice || config.defaultVoice;
}

/** Client per il "tuo LLM" (qualsiasi endpoint compatibile OpenAI: Ollama, vLLM, LM Studio, Azure...). */
export function customLlm(settings: UserSettings) {
  const e = settings.engine;
  if (!e.customLlmBaseUrl || !e.customLlmModel) return null;
  return {
    client: new OpenAI({ apiKey: e.customLlmApiKey || 'none', baseURL: e.customLlmBaseUrl }),
    model: e.customLlmModel,
  };
}
