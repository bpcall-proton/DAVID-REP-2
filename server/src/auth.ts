import { SignJWT, jwtVerify } from 'jose';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config.js';
import type { DB } from './store/index.js';

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: 'user' | 'admin';
  status: string;
}

const secret = () => new TextEncoder().encode(config.appSecret);

export async function signToken(userId: number) {
  return new SignJWT({}).setProtectedHeader({ alg: 'HS256' }).setSubject(String(userId)).setIssuedAt().setExpirationTime('7d').sign(secret());
}

declare module 'fastify' {
  interface FastifyRequest {
    user?: AuthUser;
  }
}

export function makeAuth(db: DB) {
  async function requireUser(req: FastifyRequest, reply: FastifyReply) {
    const h = req.headers.authorization ?? '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    try {
      const { payload } = await jwtVerify(token, secret());
      const row = await db.get('users', Number(payload.sub));
      if (!row) return reply.code(401).send({ error: 'Sessione non valida' });
      const user: AuthUser = { id: row.id, email: row.email, name: row.name, role: row.role, status: row.status };
      if (user.status !== 'active') return reply.code(403).send({ error: 'Account bloccato: contatta l’assistenza' });
      req.user = user;
    } catch {
      return reply.code(401).send({ error: 'Accesso richiesto' });
    }
  }
  async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
    await requireUser(req, reply);
    if (reply.sent) return;
    if (req.user?.role !== 'admin') return reply.code(403).send({ error: 'Solo amministratori' });
  }
  return { requireUser, requireAdmin };
}
