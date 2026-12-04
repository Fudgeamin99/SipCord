// Control panel API for the people who run this SipCord server (OPERATOR_EMAILS).
// It shows health and usage, and can suspend accounts, sign people out, delete groups
// and close sign-ups. It never exposes passwords, messages or SIP details.
import { readFileSync } from 'node:fs';
import os from 'node:os';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isOperatorEmail, requireOperator } from './auth';
import { config } from './config';
import { db } from './db';
import type { Realtime } from './realtime';

const VERSION: string = (() => {
  try {
    return JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
})();
const startedAt = Date.now();

export async function signupsOpen(): Promise<boolean> {
  const s = await db.setting.findUnique({ where: { key: 'signupsOpen' } });
  return s?.value !== 'false';
}

const PAGE = 50;

export function registerOperatorRoutes(auth: FastifyInstance, rt: Realtime) {
  auth.register(async (op) => {
    op.addHook('preHandler', requireOperator);

    op.get('/api/operator/overview', async () => {
      const dayAgo = new Date(Date.now() - 24 * 3600 * 1000);
      let database: { ok: boolean; error?: string } = { ok: true };
      try {
        await db.$queryRaw`SELECT 1`;
      } catch (e) {
        database = { ok: false, error: (e as Error).message.slice(0, 200) };
      }
      const [users, suspended, newUsers, groups, channels, messages, messagesToday] = database.ok
        ? await Promise.all([
            db.user.count(),
            db.user.count({ where: { suspendedAt: { not: null } } }),
            db.user.count({ where: { createdAt: { gte: dayAgo } } }),
            db.server.count(),
            db.channel.count({ where: { serverId: { not: null } } }),
            db.message.count(),
            db.message.count({ where: { createdAt: { gte: dayAgo } } }),
          ])
        : [0, 0, 0, 0, 0, 0, 0];
      const voice = rt.bridge.enabled ? await rt.bridge.check() : { ok: false, error: 'Not set up (peer-to-peer voice only)' };
      const mem = process.memoryUsage();
      return {
        version: VERSION,
        uptimeSeconds: Math.round((Date.now() - startedAt) / 1000),
        signupsOpen: database.ok ? await signupsOpen() : true,
        totals: { users, suspended, newUsers, groups, channels, messages, messagesToday },
        live: rt.stats(),
        health: {
          database,
          voiceServer: voice,
          sipGateway: rt.bridge.sipEnabled
            ? { ok: voice.ok, detail: `PBXs dial ${config.livekit.sipDomain}`, error: voice.ok ? undefined : 'Voice server unreachable' }
            : { ok: false, error: 'Not set up' },
          turn: config.turnUrls.length ? { ok: true, detail: config.turnUrls[0] } : { ok: false, error: 'Not set up (calls may fail behind strict firewalls)' },
        },
        system: {
          memoryMb: Math.round(mem.rss / 1024 / 1024),
          systemMemoryMb: Math.round(os.totalmem() / 1024 / 1024),
          freeMemoryMb: Math.round(os.freemem() / 1024 / 1024),
          load: os.loadavg()[0],
          cpus: os.cpus().length,
        },
      };
    });

    op.get('/api/operator/users', async (req) => {
      const q = z.object({ q: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(0).max(10000).optional() }).parse(req.query);
      const where = q.q
        ? { OR: [{ email: { contains: q.q, mode: 'insensitive' as const } }, { displayName: { contains: q.q, mode: 'insensitive' as const } }] }
        : {};
      const [total, rows] = await Promise.all([
        db.user.count({ where }),
        db.user.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (q.page ?? 0) * PAGE,
          take: PAGE,
          select: { id: true, email: true, displayName: true, createdAt: true, suspendedAt: true, _count: { select: { memberships: true, messages: true } } },
        }),
      ]);
      return {
        total,
        pageSize: PAGE,
        users: rows.map((u) => ({
          id: u.id,
          email: u.email,
          displayName: u.displayName,
          createdAt: u.createdAt.toISOString(),
          suspended: !!u.suspendedAt,
          groups: u._count.memberships,
          messages: u._count.messages,
          online: rt.isOnline(u.id),
          isOperator: isOperatorEmail(u.email),
        })),
      };
    });

    const target = async (id: string, reply: any, me: string) => {
      const user = await db.user.findUnique({ where: { id } });
      if (!user) return void reply.code(404).send({ error: 'No such account.' });
      if (user.id === me) return void reply.code(400).send({ error: "You can't do that to your own account." });
      if (isOperatorEmail(user.email)) return void reply.code(400).send({ error: 'That account runs this server. Remove it from OPERATOR_EMAILS first.' });
      return user;
    };

    op.post('/api/operator/users/:id/suspend', async (req, reply) => {
      const body = z.object({ suspended: z.boolean() }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Say whether to suspend.' });
      const user = await target((req.params as { id: string }).id, reply, req.userId);
      if (!user) return;
      await db.user.update({
        where: { id: user.id },
        data: body.data.suspended ? { suspendedAt: new Date(), tokenVersion: { increment: 1 } } : { suspendedAt: null },
      });
      if (body.data.suspended) rt.disconnectUser(user.id);
      req.log.info({ operator: req.userId, user: user.id, suspended: body.data.suspended }, 'operator: suspend');
      return { ok: true };
    });

    op.post('/api/operator/users/:id/sign-out', async (req, reply) => {
      const user = await target((req.params as { id: string }).id, reply, req.userId);
      if (!user) return;
      await db.user.update({ where: { id: user.id }, data: { tokenVersion: { increment: 1 } } });
      rt.disconnectUser(user.id);
      req.log.info({ operator: req.userId, user: user.id }, 'operator: sign out everywhere');
      return { ok: true };
    });

    op.get('/api/operator/groups', async (req) => {
      const q = z.object({ q: z.string().trim().max(100).optional(), page: z.coerce.number().int().min(0).max(10000).optional() }).parse(req.query);
      const where = q.q ? { name: { contains: q.q, mode: 'insensitive' as const } } : {};
      const [total, rows] = await Promise.all([
        db.server.count({ where }),
        db.server.findMany({
          where,
          orderBy: { createdAt: 'desc' },
          skip: (q.page ?? 0) * PAGE,
          take: PAGE,
          select: {
            id: true,
            name: true,
            createdAt: true,
            owner: { select: { displayName: true, email: true } },
            _count: { select: { members: true, channels: true } },
          },
        }),
      ]);
      return {
        total,
        pageSize: PAGE,
        groups: rows.map((g) => ({
          id: g.id,
          name: g.name,
          createdAt: g.createdAt.toISOString(),
          owner: g.owner.displayName,
          ownerEmail: g.owner.email,
          members: g._count.members,
          channels: g._count.channels,
        })),
      };
    });

    op.delete('/api/operator/groups/:id', async (req, reply) => {
      const id = (req.params as { id: string }).id;
      const group = await db.server.findUnique({ where: { id } });
      if (!group) return reply.code(404).send({ error: 'No such group.' });
      await db.$transaction([db.pendingSipWipe.deleteMany({ where: { serverId: id } }), db.server.delete({ where: { id } })]);
      rt.disconnectServer(id);
      req.log.info({ operator: req.userId, group: id }, 'operator: delete group');
      return { ok: true };
    });

    op.put('/api/operator/settings', async (req, reply) => {
      const body = z.object({ signupsOpen: z.boolean() }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Bad settings.' });
      await db.setting.upsert({
        where: { key: 'signupsOpen' },
        create: { key: 'signupsOpen', value: String(body.data.signupsOpen) },
        update: { value: String(body.data.signupsOpen) },
      });
      return { ok: true, signupsOpen: body.data.signupsOpen };
    });
  });
}
