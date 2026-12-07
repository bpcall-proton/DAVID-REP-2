import nodemailer from 'nodemailer';
import { config } from '../config.js';
import type { UserSettings } from './settings.js';

export function mailerConfigured(s?: UserSettings) {
  return Boolean(s?.integrations.smtpHost || config.smtp.host);
}

export async function sendMail(
  s: UserSettings | undefined,
  to: string,
  subject: string,
  text: string,
  extra: { inReplyTo?: string; references?: string; cc?: string } = {},
) {
  const i = s?.integrations;
  const own = Boolean(i?.smtpHost);
  const host = own ? i!.smtpHost : config.smtp.host;
  if (!host) throw new Error('Email non configurata: Impostazioni → Integrazioni → Email (SMTP).');
  const port = own ? i!.smtpPort : config.smtp.port;
  const transport = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    auth: own ? { user: i!.smtpUser, pass: i!.smtpPass } : config.smtp.user ? { user: config.smtp.user, pass: config.smtp.pass } : undefined,
  });
  const from = (own ? i!.smtpFrom || i!.smtpUser : config.smtp.from || config.smtp.user) || undefined;
  const info = await transport.sendMail({ from, to, subject, text, ...extra });
  return { messageId: info.messageId as string, from: from ?? '' };
}
