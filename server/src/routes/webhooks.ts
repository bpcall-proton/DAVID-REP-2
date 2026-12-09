import type { FastifyPluginAsync } from 'fastify';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Stripe from 'stripe';
import { find, withDefaults, type DB } from '../store/index.js';
import { config } from '../config.js';
import { activatePlan, applyPack, applyTopup } from '../services/billing.js';
import { handleIncomingCall } from '../services/phone.js';
import { openaiFor } from '../services/openai.js';
import { allUserSettings, getSettings } from '../services/settings.js';
import { knownCallerNote } from '../services/agenda.js';
import { saveContact } from '../services/contacts.js';
import { handleCallback } from '../services/google.js';
import { runTextAgent } from '../services/textAgent.js';
import { sendWhatsapp } from '../services/whatsapp.js';

/** Solo per scegliere la pagina di ritorno: la firma dello stato viene verificata in handleCallback. */
function statePurpose(state?: string) {
  try {
    return JSON.parse(Buffer.from(state?.split('.')[1] ?? '', 'base64url').toString()).p === 'drive' ? 'drive' : 'calendar';
  } catch {
    return 'calendar';
  }
}

export const webhookRoutes =
  (db: DB): FastifyPluginAsync =>
  async (app) => {
    // Pagamenti Stripe completati
    app.post('/stripe', async (req, reply) => {
      if (!config.stripeKey || !config.stripeWebhookSecret) return reply.code(503).send({ error: 'Stripe non configurato' });
      const stripe = new Stripe(config.stripeKey);
      let event: Stripe.Event;
      try {
        event = stripe.webhooks.constructEvent(req.rawBody ?? '', String(req.headers['stripe-signature'] ?? ''), config.stripeWebhookSecret);
      } catch {
        return reply.code(400).send({ error: 'Firma non valida' });
      }
      if (event.type === 'checkout.session.completed') {
        const s = event.data.object as Stripe.Checkout.Session;
        const { userId, type, id, saleCentsPerMinute } = s.metadata ?? {};
        if (userId && type === 'topup') await applyTopup(db, Number(userId), s.amount_total ?? 0, Number(saleCentsPerMinute), s.id);
        else if (userId && id) {
          if (type === 'plan') await activatePlan(db, Number(userId), id, s.id);
          else await applyPack(db, Number(userId), id, s.id);
        }
      }
      return { received: true };
    });

    // Chiamate SIP in arrivo su OpenAI Realtime (centralino → sip.api.openai.com)
    app.post('/openai', async (req, reply) => {
      let event: any;
      try {
        event = await openaiFor().webhooks.unwrap(req.rawBody ?? '', req.headers as Record<string, string>);
      } catch {
        return reply.code(400).send({ error: 'Firma webhook non valida' });
      }
      if (event.type === 'realtime.call.incoming') {
        await handleIncomingCall(db, event.data).catch((e) => app.log.error(e, 'chiamata in arrivo'));
      }
      return { ok: true };
    });

    // Ritorno dall'autorizzazione Google Calendar o Drive (redirect URI: <PUBLIC_URL>/api/webhooks/google-callback)
    app.get('/google-callback', async (req, reply) => {
      const q = req.query as { code?: string; state?: string; error?: string };
      const back = (purpose: string, esito: string) =>
        reply.redirect(purpose === 'drive' ? `/impostazioni?drive=${esito}` : `/agenda?google=${esito}`);
      const purpose = statePurpose(q.state);
      if (q.error || !q.code || !q.state) return back(purpose, 'annullato');
      try {
        return back((await handleCallback(db, q.code, q.state)).purpose, 'ok');
      } catch (e) {
        req.log.warn(e, 'google oauth');
        return back(purpose, 'errore');
      }
    });

    // WhatsApp Business Cloud API
    app.get('/whatsapp', async (req, reply) => {
      const q = req.query as Record<string, string>;
      if (q['hub.mode'] === 'subscribe' && q['hub.verify_token'] && q['hub.verify_token'] === process.env.WHATSAPP_VERIFY_TOKEN) {
        return reply.type('text/plain').send(q['hub.challenge']);
      }
      return reply.code(403).send('forbidden');
    });

    app.post('/whatsapp', async (req, reply) => {
      const appSecret = process.env.WHATSAPP_APP_SECRET;
      if (appSecret) {
        const sig = String(req.headers['x-hub-signature-256'] ?? '');
        const expected = `sha256=${createHmac('sha256', appSecret).update(req.rawBody ?? '').digest('hex')}`;
        if (sig.length !== expected.length || !timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return reply.code(401).send('bad signature');
      }
      const body = req.body as any;
      const owners = await allUserSettings(db);
      for (const entry of body?.entry ?? []) {
        for (const change of entry.changes ?? []) {
          const v = change.value ?? {};
          const phoneId = v.metadata?.phone_number_id;
          const owner = owners.find((u) => u.settings.integrations.whatsappPhoneNumberId === phoneId);
          if (!owner) continue;
          for (const m of v.messages ?? []) {
            const text = m.text?.body ?? `[${m.type}]`;
            const name = (v.contacts ?? []).find((c: any) => c.wa_id === m.from)?.profile?.name ?? null;
            await db.insert(
              'messages',
              withDefaults('messages', { user_id: owner.userId, channel: 'whatsapp', direction: 'in', counterpart: m.from, subject: name, body: text, status: 'received' }),
            );
            await saveContact(db, owner.userId, { phone: m.from, name }, { mode: 'auto', source: 'whatsapp', touch: true }).catch(() => undefined);
            if (owner.settings.automations.whatsappAutoReply && m.text?.body) await autoReply(owner.userId, m.from);
          }
        }
      }
      return { ok: true };
    });

    async function autoReply(userId: number, from: string) {
      try {
        const history = (
          await find<{ direction: string; body: string }>(db, 'messages', {
            where: { user_id: userId, channel: 'whatsapp', counterpart: from },
            order: [['id', 'desc']],
            limit: 12,
          })
        )
          .reverse()
          .map((m) => ({ role: m.direction === 'in' ? ('user' as const) : ('assistant' as const), content: m.body }));
        const reply = await runTextAgent(db, userId, 'whatsapp', history, `Stai scrivendo al numero ${from}. ${await knownCallerNote(db, userId, from, (await getSettings(db, userId)).profile.timezone)}`, from);
        if (!reply) return;
        await sendWhatsapp(await getSettings(db, userId), from, reply);
        await db.insert('messages', withDefaults('messages', { user_id: userId, channel: 'whatsapp', direction: 'out', counterpart: from, body: reply }));
      } catch (e) {
        app.log.error(e, 'risposta WhatsApp');
      }
    }
  };
