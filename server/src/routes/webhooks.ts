import type { FastifyPluginAsync } from 'fastify';
import { createHmac, timingSafeEqual } from 'node:crypto';
import Stripe from 'stripe';
import type { DB } from '../db.js';
import { config } from '../config.js';
import { activatePlan, applyPack } from '../services/billing.js';
import { handleIncomingCall } from '../services/phone.js';
import { openaiFor } from '../services/openai.js';
import { allUserSettings } from '../services/settings.js';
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
        const { userId, type, id } = s.metadata ?? {};
        if (userId && id) {
          if (type === 'plan') activatePlan(db, Number(userId), id, s.id);
          else applyPack(db, Number(userId), id, s.id);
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
        handleIncomingCall(db, event.data).catch((e) => app.log.error(e, 'chiamata in arrivo'));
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
      for (const entry of body?.entry ?? []) {
        for (const change of entry.changes ?? []) {
          const v = change.value ?? {};
          const phoneId = v.metadata?.phone_number_id;
          const owner = allUserSettings(db).find((u) => u.settings.integrations.whatsappPhoneNumberId === phoneId);
          if (!owner) continue;
          for (const m of v.messages ?? []) {
            const text = m.text?.body ?? `[${m.type}]`;
            const name = (v.contacts ?? []).find((c: any) => c.wa_id === m.from)?.profile?.name ?? null;
            db.prepare("INSERT INTO messages (user_id, channel, direction, counterpart, subject, body, status) VALUES (?, 'whatsapp', 'in', ?, ?, ?, 'received')").run(
              owner.userId,
              m.from,
              name,
              text,
            );
            if (owner.settings.automations.whatsappAutoReply && m.text?.body) void autoReply(owner.userId, m.from);
          }
        }
      }
      return { ok: true };
    });

    async function autoReply(userId: number, from: string) {
      try {
        const history = (
          db
            .prepare("SELECT direction, body FROM messages WHERE user_id = ? AND channel = 'whatsapp' AND counterpart = ? ORDER BY id DESC LIMIT 12")
            .all(userId, from) as Array<{ direction: string; body: string }>
        )
          .reverse()
          .map((m) => ({ role: m.direction === 'in' ? ('user' as const) : ('assistant' as const), content: m.body }));
        const reply = await runTextAgent(db, userId, 'whatsapp', history, `Stai scrivendo al numero ${from}.`);
        if (!reply) return;
        const { settings } = allUserSettings(db).find((u) => u.userId === userId)!;
        await sendWhatsapp(settings, from, reply);
        db.prepare("INSERT INTO messages (user_id, channel, direction, counterpart, body) VALUES (?, 'whatsapp', 'out', ?, ?)").run(userId, from, reply);
      } catch (e) {
        app.log.error(e, 'risposta WhatsApp');
      }
    }
  };
