import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import { randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { z } from 'zod';
import type { DB } from '../db.js';
import { config } from '../config.js';
import { buildInstructions, toolsFor } from '../services/assistant.js';
import { cancelAppointment, createAppointment, listAppointments, updateAppointment } from '../services/agenda.js';
import { afterChange, afterDelete, authUrl, disconnectGoogle, googleAvailable, syncCalendar } from '../services/google.js';
import { backupNow, disconnectDrive, listBackups, restoreBackup } from '../services/drive.js';
import { getEmail, imapConfig, listEmails, markSeen, sendAndStore, syncMailbox, type Folder } from '../services/mailbox.js';
import { chatMessages, listChats, sendChatMessage, whatsappConfigured } from '../services/whatsapp.js';
import { PACKS, activatePlan, applyPack, canUseVoice, consumeMinutes, getSubscription, type Plan } from '../services/billing.js';
import { openaiFor, voiceFor } from '../services/openai.js';
import { getPublicSettings, getSettings, saveSettings } from '../services/settings.js';
import { runTool } from '../services/tools.js';
import { learnFromConversation, ownerKnowledge } from '../services/memory.js';

type Guard = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;

const voiceSessions = new Map<string, { userId: number; lastBeat: number }>();

export function billVoice(db: DB, sessionId: string, userId: number, now = Date.now()) {
  const v = voiceSessions.get(sessionId);
  if (!v || v.userId !== userId) return null;
  const seconds = Math.min(90, Math.max(0, (now - v.lastBeat) / 1000));
  v.lastBeat = now;
  return consumeMinutes(db, userId, seconds, 'voce');
}

export const userRoutes =
  (db: DB, auth: { requireUser: Guard }): FastifyPluginAsync =>
  async (app) => {
    app.addHook('preHandler', auth.requireUser);
    const uid = (req: FastifyRequest) => req.user!.id;

    app.get('/me', async (req) => {
      const s = getPublicSettings(db, uid(req));
      return { user: req.user, subscription: getSubscription(db, uid(req)), profile: s.profile, engineMode: s.engine.mode };
    });

    // ---- Pagina Servizio ----
    app.get('/service', async (req) => {
      const sub = getSubscription(db, uid(req));
      return {
        subscription: sub,
        plan: sub.plan_id ? db.prepare('SELECT * FROM plans WHERE id = ?').get(sub.plan_id) : null,
        plans: db.prepare('SELECT * FROM plans WHERE active = 1 ORDER BY price_cents').all(),
        packs: PACKS,
        transactions: db.prepare('SELECT * FROM transactions WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(uid(req)),
        demoPayments: config.demoPayments,
      };
    });

    app.post('/service/checkout', async (req, reply) => {
      const body = z.object({ type: z.enum(['plan', 'pack']), id: z.string() }).parse(req.body);
      const item =
        body.type === 'plan'
          ? (db.prepare('SELECT * FROM plans WHERE id = ? AND active = 1').get(body.id) as Plan | undefined)
          : PACKS.find((p) => p.id === body.id);
      if (!item) return reply.code(404).send({ error: 'Prodotto non trovato' });
      if (config.demoPayments) {
        const ref = `demo_${randomUUID()}`;
        if (body.type === 'plan') activatePlan(db, uid(req), body.id, ref);
        else applyPack(db, uid(req), body.id, ref);
        return { ok: true, demo: true };
      }
      if (!config.stripeKey) return reply.code(503).send({ error: 'Pagamenti non configurati' });
      const stripe = new Stripe(config.stripeKey);
      const session = await stripe.checkout.sessions.create({
        mode: 'payment',
        customer_email: req.user!.email,
        line_items: [{ quantity: 1, price_data: { currency: 'eur', unit_amount: item.price_cents, product_data: { name: `David — ${item.name}` } } }],
        success_url: `${config.publicUrl}/servizio?pagamento=ok`,
        cancel_url: `${config.publicUrl}/servizio?pagamento=annullato`,
        metadata: { userId: String(uid(req)), type: body.type, id: body.id },
      });
      return { url: session.url };
    });

    app.post('/service/auto-renew', async (req) => {
      const { enabled } = z.object({ enabled: z.boolean() }).parse(req.body);
      db.prepare('UPDATE subscriptions SET auto_renew = ? WHERE user_id = ?').run(enabled ? 1 : 0, uid(req));
      return getSubscription(db, uid(req));
    });

    // ---- Impostazioni ----
    app.get('/settings', async (req) => getPublicSettings(db, uid(req)));
    app.put('/settings', async (req) => {
      const patch = (req.body ?? {}) as { integrations?: Record<string, unknown> };
      // Campi gestiti solo dal server (collegamento Google, ultime sincronizzazioni)
      for (const k of ['googleEmail', 'googleRefreshToken', 'googleLastSync', 'mailLastSync', 'driveEmail', 'driveRefreshToken', 'driveFolderId', 'driveLastBackup']) delete patch.integrations?.[k];
      const saved = saveSettings(db, uid(req), patch);
      const phone = saved.integrations.sipNumber || saved.integrations.twilioFromNumber;
      if (phone) db.prepare('UPDATE users SET phone_number = ? WHERE id = ?').run(phone, uid(req));
      return saved;
    });

    // ---- Agenda, messaggi, compiti ----
    app.get('/appointments', async (req) => {
      const q = req.query as { from?: string; to?: string };
      const from = q.from ? new Date(q.from) : new Date(Date.now() - 86400000);
      const to = q.to ? new Date(q.to) : new Date(Date.now() + 30 * 86400000);
      return listAppointments(db, uid(req), from, to);
    });
    app.post('/appointments', async (req, reply) => {
      try {
        const r = createAppointment(db, uid(req), { ...(req.body as any), source: 'manuale' });
        if (!r.ok) return reply.code(409).send(r);
        afterChange(db, uid(req), r.appointment.id);
        return r.appointment;
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
    });
    app.patch('/appointments/:id', async (req, reply) => {
      try {
        const r = updateAppointment(db, uid(req), Number((req.params as { id: string }).id), req.body as any);
        if (!r.ok) return reply.code(409).send(r);
        afterChange(db, uid(req), r.appointment.id);
        return r.appointment;
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
    });
    app.delete('/appointments/:id', async (req) => {
      const { googleEventId, ...r } = cancelAppointment(db, uid(req), Number((req.params as { id: string }).id));
      if (r.ok) afterDelete(db, uid(req), googleEventId);
      return r;
    });

    // ---- Google Calendar ----
    app.get('/google/status', async (req) => {
      const i = getSettings(db, uid(req)).integrations;
      return { available: googleAvailable(), connected: Boolean(i.googleRefreshToken), email: i.googleEmail, lastSync: i.googleLastSync };
    });
    app.post('/google/connect', async (req, reply) => {
      if (!googleAvailable()) return reply.code(400).send({ error: 'Google Calendar non è ancora attivo sulla piattaforma: l’amministratore deve impostare GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET.' });
      return { url: await authUrl(uid(req)) };
    });
    app.post('/google/sync', async (req, reply) => {
      try {
        return await syncCalendar(db, uid(req));
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
    });
    app.delete('/google', async (req) => {
      disconnectGoogle(db, uid(req));
      return { ok: true };
    });

    // ---- Google Drive (backup dei dati personali) ----
    const driveError = (reply: FastifyReply, e: unknown) => reply.code(400).send({ error: (e as Error).message });
    app.get('/drive/status', async (req) => {
      const s = getSettings(db, uid(req));
      const i = s.integrations;
      return { available: googleAvailable(), connected: Boolean(i.driveRefreshToken), email: i.driveEmail, lastBackup: i.driveLastBackup, auto: s.automations.driveAutoBackup };
    });
    app.post('/drive/connect', async (req, reply) => {
      if (!googleAvailable()) return reply.code(400).send({ error: 'Google Drive non è ancora attivo sulla piattaforma: l’amministratore deve impostare GOOGLE_CLIENT_ID e GOOGLE_CLIENT_SECRET.' });
      return { url: await authUrl(uid(req), 'drive') };
    });
    app.get('/drive/backups', async (req, reply) => listBackups(db, uid(req)).catch((e) => driveError(reply, e)));
    app.post('/drive/backup', async (req, reply) => backupNow(db, uid(req)).catch((e) => driveError(reply, e)));
    app.post('/drive/restore', async (req, reply) => {
      const { fileId } = z.object({ fileId: z.string().min(1) }).parse(req.body);
      return restoreBackup(db, uid(req), fileId).catch((e) => driveError(reply, e));
    });
    app.delete('/drive', async (req) => {
      disconnectDrive(db, uid(req));
      return { ok: true };
    });

    // ---- Posta (IMAP + SMTP) ----
    app.get('/mail', async (req) => {
      const q = req.query as { folder?: Folder; q?: string };
      const s = getSettings(db, uid(req));
      const folder: Folder = q.folder === 'sent' ? 'sent' : 'inbox';
      return { configured: Boolean(imapConfig(s)), lastSync: s.integrations.mailLastSync, emails: listEmails(db, uid(req), folder, q.q ?? '') };
    });
    app.get('/mail/:id', async (req, reply) => {
      const e = getEmail(db, uid(req), Number((req.params as { id: string }).id));
      if (!e) return reply.code(404).send({ error: 'Email non trovata' });
      void markSeen(db, uid(req), e).catch(() => undefined);
      return { ...e, seen: 1, attachments: e.attachments ? JSON.parse(e.attachments) : [] };
    });
    app.post('/mail/sync', async (req, reply) => {
      try {
        return await syncMailbox(db, uid(req));
      } catch (e) {
        return reply.code(400).send({ error: `Sincronizzazione non riuscita: ${(e as Error).message}` });
      }
    });
    app.post('/mail/send', async (req, reply) => {
      const b = z.object({ to: z.string().min(3), cc: z.string().optional(), subject: z.string(), body: z.string().min(1), replyTo: z.number().optional() }).safeParse(req.body);
      if (!b.success) return reply.code(400).send({ error: 'Destinatario e testo sono obbligatori' });
      try {
        return await sendAndStore(db, uid(req), b.data);
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
    });

    // ---- WhatsApp ----
    app.get('/whatsapp/chats', async (req) => ({ configured: whatsappConfigured(getSettings(db, uid(req))), chats: listChats(db, uid(req)) }));
    app.get('/whatsapp/chats/:phone', async (req) => chatMessages(db, uid(req), (req.params as { phone: string }).phone));
    app.post('/whatsapp/chats/:phone', async (req, reply) => {
      const text = String((req.body as { text?: string })?.text ?? '').trim();
      if (!text) return reply.code(400).send({ error: 'Messaggio vuoto' });
      try {
        await sendChatMessage(db, uid(req), getSettings(db, uid(req)), (req.params as { phone: string }).phone, text);
        return { ok: true };
      } catch (e) {
        return reply.code(400).send({ error: (e as Error).message });
      }
    });

    app.get('/messages', async (req) => db.prepare('SELECT * FROM messages WHERE user_id = ? ORDER BY id DESC LIMIT 100').all(uid(req)));
    app.get('/calls', async (req) => db.prepare('SELECT * FROM calls WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(uid(req)));
    app.get('/tasks', async (req) => db.prepare('SELECT * FROM tasks WHERE user_id = ? ORDER BY id DESC LIMIT 50').all(uid(req)));
    app.get('/memories', async (req) => db.prepare('SELECT * FROM memories WHERE user_id = ? ORDER BY id DESC').all(uid(req)));
    app.delete('/memories', async (req) => {
      db.prepare('DELETE FROM memories WHERE user_id = ?').run(uid(req));
      return { ok: true };
    });
    app.delete('/memories/:id', async (req) => {
      db.prepare('DELETE FROM memories WHERE id = ? AND user_id = ?').run(Number((req.params as { id: string }).id), uid(req));
      return { ok: true };
    });
    /** Fine conversazione personale: Sofia impara preferenze e abitudini in background. */
    app.post('/learn', async (req) => {
      const { transcript } = z.object({ transcript: z.string().max(50000) }).parse(req.body);
      const userId = uid(req);
      void learnFromConversation(db, userId, transcript).catch((e) => req.log.warn({ err: e }, 'apprendimento non riuscito'));
      return { ok: true };
    });

    // ---- Voce in tempo reale (GPT Realtime via WebRTC) ----
    app.post('/realtime/session', async (req, reply) => {
      if (!canUseVoice(db, uid(req))) return reply.code(402).send({ error: 'Minuti esauriti: rinnova o ricarica dalla Pagina Servizio.' });
      const s = getSettings(db, uid(req));
      const client = openaiFor(s);
      const secret = await client.realtime.clientSecrets.create({
        expires_after: { anchor: 'created_at', seconds: 600 },
        session: {
          type: 'realtime',
          model: config.realtimeModel,
          instructions: buildInstructions('web', s, ownerKnowledge(db, uid(req))),
          audio: {
            input: { transcription: { model: 'gpt-4o-mini-transcribe' }, turn_detection: { type: 'semantic_vad' } },
            output: { voice: voiceFor(s) as any },
          },
          tools: toolsFor('web', s) as any,
        },
      });
      const sessionId = randomUUID();
      voiceSessions.set(sessionId, { userId: uid(req), lastBeat: Date.now() });
      return { clientSecret: secret.value, model: config.realtimeModel, sessionId, minutesLeft: getSubscription(db, uid(req)).minutes_left };
    });

    app.post('/realtime/heartbeat', async (req) => {
      const { sessionId, end } = z.object({ sessionId: z.string(), end: z.boolean().optional() }).parse(req.body);
      const sub = billVoice(db, sessionId, uid(req));
      if (end) voiceSessions.delete(sessionId);
      const minutesLeft = sub?.minutes_left ?? getSubscription(db, uid(req)).minutes_left;
      return { minutesLeft, stop: minutesLeft <= 0 };
    });

    app.post('/tools/call', async (req) => {
      const { name, args } = z.object({ name: z.string(), args: z.record(z.string(), z.any()).default({}) }).parse(req.body);
      return { output: await runTool(db, uid(req), name, args, 'web') };
    });
  };
