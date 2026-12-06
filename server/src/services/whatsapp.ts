import type { UserSettings } from './settings.js';

const GRAPH = 'https://graph.facebook.com/v21.0';

export function whatsappConfigured(s: UserSettings) {
  return Boolean(s.integrations.whatsappPhoneNumberId && s.integrations.whatsappToken);
}

export const normalizePhone = (n: string) => n.replace(/[^\d]/g, '').replace(/^00/, '');

export async function sendWhatsapp(s: UserSettings, to: string, text: string) {
  if (!whatsappConfigured(s)) throw new Error('WhatsApp non configurato: Impostazioni → Integrazioni → WhatsApp Business.');
  const r = await fetch(`${GRAPH}/${s.integrations.whatsappPhoneNumberId}/messages`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${s.integrations.whatsappToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ messaging_product: 'whatsapp', to: normalizePhone(to), type: 'text', text: { body: text } }),
  });
  if (!r.ok) throw new Error(`WhatsApp ha rifiutato il messaggio (${r.status}): ${(await r.text()).slice(0, 200)}`);
}
