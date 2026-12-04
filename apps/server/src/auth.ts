import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { config } from './config';
import { db } from './db';

export const hashPassword = (pw: string) => bcrypt.hash(pw, 12);
export const checkPassword = (pw: string, hash: string) => bcrypt.compare(pw, hash);
/** Compared against when the email is unknown, so response time does not reveal which emails exist. */
export const DUMMY_HASH = bcrypt.hashSync('sipcord-dummy-password', 12);

export function signToken(user: { id: string; tokenVersion: number }): string {
  return jwt.sign({ sub: user.id, tv: user.tokenVersion }, config.jwtSecret, { expiresIn: '14d', algorithm: 'HS256' });
}

function decode(token: string): { userId: string; tv: number } | null {
  try {
    const payload = jwt.verify(token, config.jwtSecret, { algorithms: ['HS256'] });
    if (typeof payload !== 'object' || typeof payload.sub !== 'string') return null;
    return { userId: payload.sub, tv: typeof payload.tv === 'number' ? payload.tv : 0 };
  } catch {
    return null;
  }
}

/** Checks the token's signature and that the account still exists, isn't suspended and wasn't signed out everywhere. */
export async function userForToken(token: string) {
  const t = token ? decode(token) : null;
  if (!t) return null;
  const user = await db.user.findUnique({ where: { id: t.userId } });
  if (!user || user.suspendedAt || user.tokenVersion !== t.tv) return null;
  return user;
}

export const isOperatorEmail = (email: string) => config.operatorEmails.includes(email.toLowerCase());

declare module 'fastify' {
  interface FastifyRequest {
    userId: string;
    userEmail: string;
  }
}

export async function requireUser(req: FastifyRequest, reply: FastifyReply) {
  const header = req.headers.authorization ?? '';
  const user = await userForToken(header.startsWith('Bearer ') ? header.slice(7) : '');
  if (!user) {
    return reply.code(401).send({ error: 'Sign in first.' });
  }
  req.userId = user.id;
  req.userEmail = user.email;
}

export async function requireOperator(req: FastifyRequest, reply: FastifyReply) {
  if (!isOperatorEmail(req.userEmail)) return reply.code(403).send({ error: 'Only the people who run this server can do that.' });
}
