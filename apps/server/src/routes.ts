import crypto from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Channel, ServerDetail, ServerMember, ServerSummary } from '@app/shared';
import { DUMMY_HASH, checkPassword, hashPassword, isOperatorEmail, requireUser, signToken } from './auth';
import { registerOperatorRoutes, signupsOpen } from './operator';
import { channelForUser, isMember, roleIn, sharesSpace } from './access';
import { db } from './db';
import { MESSAGE_INCLUDE, toChannel, toMessage, toPublicUser } from './mappers';
import { searchGifs } from './gifs';
import { iceServersFor } from './turn';
import type { Realtime } from './realtime';
import { newSipKey } from './voiceBridge';
import { config } from './config';

const newInviteCode = () => crypto.randomBytes(5).toString('base64url');

const TEMPLATES: Record<string, { name: string; kind: 'text' | 'voice' }[]> = {
  friends: [
    { name: 'general', kind: 'text' },
    { name: 'Lounge', kind: 'voice' },
  ],
  team: [
    { name: 'announcements', kind: 'text' },
    { name: 'general', kind: 'text' },
    { name: 'Meeting Room', kind: 'voice' },
    { name: 'Focus Room', kind: 'voice' },
  ],
  empty: [{ name: 'general', kind: 'text' }],
};

const sipUriSchema = z
  .string()
  .trim()
  .max(200)
  .regex(/^sips?:[^@\s]+@[^\s]+$/i, 'A SIP address looks like sip:user@domain.');

function serverSummary(s: { id: string; name: string; ownerId: string; inviteCode: string }): ServerSummary {
  return { id: s.id, name: s.name, ownerId: s.ownerId, inviteCode: s.inviteCode };
}

async function serverDetail(serverId: string): Promise<ServerDetail | null> {
  const s = await db.server.findUnique({
    where: { id: serverId },
    include: {
      channels: { orderBy: [{ position: 'asc' }, { createdAt: 'asc' }] },
      members: { include: { user: true } },
    },
  });
  if (!s) return null;
  return {
    ...serverSummary(s),
    channels: s.channels.map((c) => toChannel(c)),
    members: s.members.map((m) => ({ ...toPublicUser(m.user), role: m.role as ServerMember['role'], nickname: m.nickname })),
  };
}

export function registerRoutes(app: FastifyInstance, rt: Realtime) {
  app.get('/api/health', async () => ({ ok: true }));

  // ---- Auth ---------------------------------------------------------------
  const credentials = z.object({
    email: z.string().trim().toLowerCase().email(),
    password: z.string().min(10, 'Use at least 10 characters.').max(72, 'Use at most 72 characters.'),
  });

  app.post('/api/auth/register', { config: { rateLimit: { max: 5, timeWindow: '10 minutes' } } }, async (req, reply) => {
    const body = credentials.extend({ displayName: z.string().trim().min(1).max(40) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: body.error.issues[0].message });
    if (!isOperatorEmail(body.data.email) && !(await signupsOpen())) {
      return reply.code(403).send({ error: 'New sign-ups are closed on this server.' });
    }
    const exists = await db.user.findUnique({ where: { email: body.data.email } });
    if (exists) return reply.code(409).send({ error: 'That email already has an account.' });
    const user = await db.user.create({
      data: {
        email: body.data.email,
        displayName: body.data.displayName,
        passwordHash: await hashPassword(body.data.password),
      },
    });
    return { token: signToken(user), user: toPublicUser(user) };
  });

  app.post('/api/auth/login', { config: { rateLimit: { max: 10, timeWindow: '5 minutes' } } }, async (req, reply) => {
    const body = z.object({ email: z.string().trim().toLowerCase().email(), password: z.string().min(1).max(200) }).safeParse(req.body);
    if (!body.success) return reply.code(400).send({ error: 'Enter your email and password.' });
    const user = await db.user.findUnique({ where: { email: body.data.email } });
    const valid = await checkPassword(body.data.password, user?.passwordHash ?? DUMMY_HASH);
    if (!user || !valid) {
      return reply.code(401).send({ error: 'Wrong email or password.' });
    }
    if (user.suspendedAt) return reply.code(403).send({ error: 'This account is suspended. Contact whoever runs this server.' });
    return { token: signToken(user), user: toPublicUser(user) };
  });

  // ---- LiveKit webhooks (signed with the LiveKit API secret) ------------------
  app.register(async (hooks) => {
    hooks.addContentTypeParser(['application/webhook+json', 'application/json'], { parseAs: 'string' }, (_req, body, done) => done(null, body));
    hooks.post('/api/livekit/webhook', async (req, reply) => {
      if (!rt.bridge.enabled) return reply.code(404).send({ error: 'Not enabled.' });
      const ok = await rt.bridge.handleWebhook(String(req.body ?? ''), req.headers.authorization);
      return ok ? { ok: true } : reply.code(401).send({ error: 'Bad signature.' });
    });
  });

  // ---- Everything below needs a signed-in user -----------------------------
  app.register(async (auth) => {
    auth.addHook('preHandler', requireUser);
    registerOperatorRoutes(auth, rt);

    auth.get('/api/me', async (req, reply) => {
      const user = await db.user.findUnique({ where: { id: req.userId } });
      if (!user) return reply.code(401).send({ error: 'Sign in again.' });
      return { user: toPublicUser(user), email: user.email, isOperator: isOperatorEmail(user.email) };
    });

    auth.patch('/api/me', async (req, reply) => {
      const body = z
        .object({
          displayName: z.string().trim().min(1).max(40).optional(),
          publicSipUri: z.union([sipUriSchema, z.literal(''), z.null()]).optional(),
        })
        .safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0].message });
      const { displayName, publicSipUri } = body.data;
      const user = await db.user.update({
        where: { id: req.userId },
        data: {
          ...(displayName !== undefined ? { displayName } : {}),
          ...(publicSipUri !== undefined ? { publicSipUri: publicSipUri || null } : {}),
        },
      });
      return { user: toPublicUser(user) };
    });

    auth.get('/api/ice', async (req) => ({ iceServers: iceServersFor(req.userId) }));

    // ---- Servers -------------------------------------------------------------
    auth.get('/api/servers', async (req) => {
      const servers = await db.server.findMany({
        where: { members: { some: { userId: req.userId } } },
        orderBy: { createdAt: 'asc' },
      });
      return { servers: servers.map(serverSummary) };
    });

    auth.post('/api/servers', async (req, reply) => {
      const body = z
        .object({
          name: z.string().trim().min(1).max(60),
          template: z.enum(['friends', 'team', 'empty']).default('friends'),
        })
        .safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0].message });
      const server = await db.server.create({
        data: {
          name: body.data.name,
          ownerId: req.userId,
          inviteCode: newInviteCode(),
          members: { create: { userId: req.userId, role: 'owner' } },
          channels: {
            create: TEMPLATES[body.data.template].map((c, i) => ({
              ...c,
              position: i,
              sipKey: c.kind === 'voice' ? newSipKey() : null,
            })),
          },
        },
      });
      rt.joinServerRoom(req.userId, server.id);
      return { server: await serverDetail(server.id) };
    });

    auth.get<{ Params: { id: string } }>('/api/servers/:id', async (req, reply) => {
      if (!(await isMember(req.userId, req.params.id))) return reply.code(404).send({ error: 'Server not found.' });
      return { server: await serverDetail(req.params.id) };
    });

    auth.post<{ Params: { id: string } }>('/api/servers/:id/channels', async (req, reply) => {
      const server = await db.server.findUnique({ where: { id: req.params.id } });
      if (!server || server.ownerId !== req.userId) {
        return reply.code(403).send({ error: 'Only the server owner can add channels.' });
      }
      const body = z
        .object({ name: z.string().trim().min(1).max(60), kind: z.enum(['text', 'voice']) })
        .safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: body.error.issues[0].message });
      const count = await db.channel.count({ where: { serverId: server.id } });
      const name = body.data.kind === 'text' ? body.data.name.toLowerCase().replace(/\s+/g, '-') : body.data.name;
      const channel = toChannel(
        await db.channel.create({
          data: { serverId: server.id, name, kind: body.data.kind, position: count, sipKey: body.data.kind === 'voice' ? newSipKey() : null },
        }),
      );
      rt.toServer(server.id, 'channel:created', channel);
      return { channel };
    });

    // The group owner can rename or delete channels.
    auth.patch<{ Params: { id: string; channelId: string } }>('/api/servers/:id/channels/:channelId', async (req, reply) => {
      const body = z.object({ name: z.string().trim().min(1).max(60) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Name must be 1 to 60 characters.' });
      if ((await roleIn(req.userId, req.params.id)) !== 'owner') return reply.code(403).send({ error: 'Only the group owner can change channels.' });
      const existing = await db.channel.findFirst({ where: { id: req.params.channelId, serverId: req.params.id } });
      if (!existing) return reply.code(404).send({ error: 'No such channel.' });
      const name = existing.kind === 'text' ? body.data.name.toLowerCase().replace(/\s+/g, '-') : body.data.name;
      const channel = toChannel(await db.channel.update({ where: { id: existing.id }, data: { name } }));
      rt.toServer(req.params.id, 'channel:updated', channel);
      return { channel };
    });

    auth.delete<{ Params: { id: string; channelId: string } }>('/api/servers/:id/channels/:channelId', async (req, reply) => {
      if ((await roleIn(req.userId, req.params.id)) !== 'owner') return reply.code(403).send({ error: 'Only the group owner can delete channels.' });
      const existing = await db.channel.findFirst({ where: { id: req.params.channelId, serverId: req.params.id } });
      if (!existing) return reply.code(404).send({ error: 'No such channel.' });
      if (existing.kind === 'text' && (await db.channel.count({ where: { serverId: req.params.id, kind: 'text' } })) <= 1) {
        return reply.code(400).send({ error: 'A group needs at least one text channel.' });
      }
      await db.channel.delete({ where: { id: existing.id } });
      rt.toServer(req.params.id, 'channel:deleted', { serverId: req.params.id, channelId: existing.id });
      return { ok: true };
    });

    // Only the person who created the server can make or remove admins.
    auth.patch<{ Params: { id: string; userId: string } }>('/api/servers/:id/members/:userId', async (req, reply) => {
      const body = z.object({ role: z.enum(['admin', 'member']) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Role must be admin or member.' });
      if ((await roleIn(req.userId, req.params.id)) !== 'owner') {
        return reply.code(403).send({ error: 'Only the server owner can change admins.' });
      }
      const target = await roleIn(req.params.userId, req.params.id);
      if (!target) return reply.code(404).send({ error: 'They are not in this server.' });
      if (target === 'owner') return reply.code(400).send({ error: "The owner's role cannot be changed." });
      await db.member.update({
        where: { userId_serverId: { userId: req.params.userId, serverId: req.params.id } },
        data: { role: body.data.role },
      });
      rt.toServer(req.params.id, 'member:role', { serverId: req.params.id, userId: req.params.userId, role: body.data.role });
      return { ok: true };
    });

    // The group owner can rename it.
    auth.patch<{ Params: { id: string } }>('/api/servers/:id', async (req, reply) => {
      const body = z.object({ name: z.string().trim().min(1).max(60) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Name must be 1 to 60 characters.' });
      const role = await roleIn(req.userId, req.params.id);
      if (!role) return reply.code(404).send({ error: 'No such group.' });
      if (role !== 'owner') return reply.code(403).send({ error: 'Only the group owner can change its settings.' });
      const server = await db.server.update({ where: { id: req.params.id }, data: { name: body.data.name } });
      rt.toServer(server.id, 'server:updated', serverSummary(server));
      return { server: serverSummary(server) };
    });

    // The group owner can replace the invite code, so old invites stop working.
    auth.post<{ Params: { id: string } }>('/api/servers/:id/invite', async (req, reply) => {
      const role = await roleIn(req.userId, req.params.id);
      if (!role) return reply.code(404).send({ error: 'No such group.' });
      if (role !== 'owner') return reply.code(403).send({ error: 'Only the group owner can reset the invite code.' });
      const server = await db.server.update({ where: { id: req.params.id }, data: { inviteCode: newInviteCode() } });
      rt.toServer(server.id, 'server:updated', serverSummary(server));
      return { server: serverSummary(server) };
    });

    // Anyone in a group can set the name they're shown with there (empty clears it).
    auth.patch<{ Params: { id: string } }>('/api/servers/:id/me', async (req, reply) => {
      const body = z.object({ nickname: z.string().trim().max(32) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Nickname can be up to 32 characters.' });
      if (!(await roleIn(req.userId, req.params.id))) return reply.code(404).send({ error: 'You are not in this group.' });
      const nickname = body.data.nickname || null;
      await db.member.update({ where: { userId_serverId: { userId: req.userId, serverId: req.params.id } }, data: { nickname } });
      rt.toServer(req.params.id, 'member:nickname', { serverId: req.params.id, userId: req.userId, nickname });
      return { nickname };
    });

    // Anyone but the owner can leave a group. (The owner deletes it instead.)
    auth.post<{ Params: { id: string } }>('/api/servers/:id/leave', async (req, reply) => {
      const role = await roleIn(req.userId, req.params.id);
      if (!role) return reply.code(404).send({ error: 'You are not in this group.' });
      if (role === 'owner') return reply.code(400).send({ error: 'The owner cannot leave. Delete the group instead.' });
      const id = req.params.id;
      await db.member.delete({ where: { userId_serverId: { userId: req.userId, serverId: id } } });
      rt.leaveServerRoom(req.userId, id);
      rt.toServer(id, 'member:left', { serverId: id, userId: req.userId });
      return { ok: true };
    });

    // The person who created a group can delete it, for everyone.
    auth.delete<{ Params: { id: string } }>('/api/servers/:id', async (req, reply) => {
      const role = await roleIn(req.userId, req.params.id);
      if (!role) return reply.code(404).send({ error: 'No such group.' });
      if (role !== 'owner') return reply.code(403).send({ error: 'Only the group owner can delete it.' });
      const id = req.params.id;
      await db.$transaction([db.pendingSipWipe.deleteMany({ where: { serverId: id } }), db.server.delete({ where: { id } })]);
      rt.disconnectServer(id);
      req.log.info({ owner: req.userId, group: id }, 'owner deleted group');
      return { ok: true };
    });

    // ---- Invites -------------------------------------------------------------
    auth.get<{ Params: { code: string } }>('/api/invites/:code', { config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } }, async (req, reply) => {
      const server = await db.server.findUnique({
        where: { inviteCode: req.params.code },
        include: { _count: { select: { members: true } } },
      });
      if (!server) return reply.code(404).send({ error: 'That invite is not valid.' });
      return { server: { id: server.id, name: server.name, memberCount: server._count.members } };
    });

    auth.post<{ Params: { code: string } }>('/api/invites/:code/join', { config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req, reply) => {
      const server = await db.server.findUnique({ where: { inviteCode: req.params.code } });
      if (!server) return reply.code(404).send({ error: 'That invite is not valid.' });
      const already = await isMember(req.userId, server.id);
      if (!already) {
        await db.member.create({ data: { userId: req.userId, serverId: server.id } });
        const user = await db.user.findUniqueOrThrow({ where: { id: req.userId } });
        rt.toServer(server.id, 'member:joined', { serverId: server.id, user: { ...toPublicUser(user), role: 'member' } });
        rt.joinServerRoom(req.userId, server.id);
        // "<name> just showed up!" in the group's first text channel, with a Wave button.
        const first = await db.channel.findFirst({ where: { serverId: server.id, kind: 'text' }, orderBy: { position: 'asc' }, include: { participants: true } });
        if (first) {
          const msg = await db.message.create({ data: { channelId: first.id, authorId: req.userId, content: 'joined', kind: 'join' }, include: MESSAGE_INCLUDE });
          rt.deliver(first, 'message:new', toMessage(msg));
        }
      }
      return { server: await serverDetail(server.id) };
    });

    // ---- Messages ------------------------------------------------------------
    auth.get<{ Params: { id: string }; Querystring: { before?: string } }>(
      '/api/channels/:id/messages',
      async (req, reply) => {
        const channel = await channelForUser(req.userId, req.params.id);
        if (!channel || channel.kind === 'voice') return reply.code(404).send({ error: 'Channel not found.' });
        const before = req.query.before ? new Date(req.query.before) : undefined;
        const rows = await db.message.findMany({
          where: { channelId: channel.id, ...(before && !isNaN(+before) ? { createdAt: { lt: before } } : {}) },
          include: MESSAGE_INCLUDE,
          orderBy: { createdAt: 'desc' },
          take: 50,
        });
        return { messages: rows.reverse().map(toMessage) };
      },
    );

    auth.get<{ Params: { id: string } }>('/api/channels/:id/pins', async (req, reply) => {
      const channel = await channelForUser(req.userId, req.params.id);
      if (!channel || channel.kind === 'voice') return reply.code(404).send({ error: 'Channel not found.' });
      const rows = await db.message.findMany({ where: { channelId: channel.id, pinned: true }, include: MESSAGE_INCLUDE, orderBy: { createdAt: 'desc' }, take: 50 });
      return { messages: rows.map(toMessage) };
    });

    // ---- GIFs ------------------------------------------------------------------
    auth.get('/api/features', async () => ({ gifs: !!config.gifApiKey }));

    auth.get<{ Querystring: { q?: string; page?: string } }>(
      '/api/gifs',
      { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } },
      async (req, reply) => {
        if (!config.gifApiKey) return reply.code(404).send({ error: 'GIFs are not set up on this server.' });
        try {
          return await searchGifs(String(req.query.q ?? ''), Number(req.query.page) || 1);
        } catch (e) {
          req.log.warn({ err: (e as Error).message }, 'gif search failed');
          return reply.code(502).send({ error: 'GIF search is not available right now.' });
        }
      },
    );

    // ---- Voice channels on the media server --------------------------------------
    auth.get('/api/voice/config', async () => ({ bridge: rt.bridge.enabled, sip: rt.bridge.sipEnabled }));

    auth.post<{ Params: { id: string } }>(
      '/api/voice/:id/join',
      { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } },
      async (req, reply) => {
        if (!rt.bridge.enabled) return reply.code(503).send({ error: 'The voice server is not set up.' });
        const body = z
          .object({ mode: z.enum(['app', 'sip']), callerUser: z.string().trim().min(1).max(64).regex(/^[^@\s:;]+$/).optional() })
          .safeParse(req.body);
        if (!body.success) return reply.code(400).send({ error: 'Bad request.' });
        let channel = await channelForUser(req.userId, req.params.id);
        if (!channel || channel.kind !== 'voice') return reply.code(404).send({ error: 'Voice channel not found.' });
        if (!channel.sipKey) {
          channel = { ...channel, ...(await db.channel.update({ where: { id: channel.id }, data: { sipKey: newSipKey() } })) };
        }
        const user = toPublicUser(await db.user.findUniqueOrThrow({ where: { id: req.userId } }));
        const room = rt.bridge.roomName(channel.sipKey!);
        if (body.data.mode === 'sip') {
          if (!rt.bridge.sipEnabled) return reply.code(503).send({ error: 'SIP access to voice channels is not set up.' });
          if (!body.data.callerUser) return reply.code(400).send({ error: 'Missing your SIP user.' });
          rt.bridge.expectSipJoin(room, user, body.data.callerUser);
          return { sipAddress: rt.bridge.sipAddress(channel.sipKey!) };
        }
        return { url: config.livekit.url, token: await rt.bridge.appToken(user, room) };
      },
    );

    // ---- Direct messages -----------------------------------------------------
    auth.get('/api/dms', async (req) => {
      const channels = await db.channel.findMany({
        where: { kind: 'dm', participants: { some: { userId: req.userId } } },
        include: { participants: { include: { user: true } } },
        orderBy: { createdAt: 'desc' },
      });
      const dms: Channel[] = channels.map((c) =>
        toChannel(c, c.participants.map((p) => toPublicUser(p.user))),
      );
      return { dms };
    });

    auth.post('/api/dms', async (req, reply) => {
      const body = z.object({ userId: z.string().min(1) }).safeParse(req.body);
      if (!body.success) return reply.code(400).send({ error: 'Pick someone to message.' });
      const other = body.data.userId;
      if (other === req.userId) return reply.code(400).send({ error: 'You cannot message yourself.' });
      if (!(await sharesSpace(req.userId, other))) {
        return reply.code(403).send({ error: 'You can only message people who share a server with you.' });
      }
      let channel = await db.channel.findFirst({
        where: {
          kind: 'dm',
          AND: [{ participants: { some: { userId: req.userId } } }, { participants: { some: { userId: other } } }],
        },
        include: { participants: { include: { user: true } } },
      });
      if (!channel) {
        channel = await db.channel.create({
          data: { kind: 'dm', name: 'dm', participants: { create: [{ userId: req.userId }, { userId: other }] } },
          include: { participants: { include: { user: true } } },
        });
      }
      return { dm: toChannel(channel, channel.participants.map((p) => toPublicUser(p.user))) };
    });
  });
}
