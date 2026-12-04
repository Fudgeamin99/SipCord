import type { Server as HttpServer } from 'node:http';
import { Server, type Socket } from 'socket.io';
import type { ClientToServerEvents, PublicUser, ServerToClientEvents, VoiceMember } from '@app/shared';
import { channelForUser, contactIds, isAdminRole, roleIn } from './access';
import crypto from 'node:crypto';
import { userForToken } from './auth';
import { config } from './config';
import { db } from './db';
import { toMessage, toPublicUser } from './mappers';
import { ROOM_PREFIX, VoiceBridge } from './voiceBridge';

type IO = Server<ClientToServerEvents, ServerToClientEvents>;
type Sock = Socket<ClientToServerEvents, ServerToClientEvents, Record<string, never>, { user: PublicUser; serverIds: string[]; contacts: Set<string> }>;

const userRoom = (id: string) => `user:${id}`;
const serverRoom = (id: string) => `server:${id}`;
const voiceRoom = (id: string) => `voice:${id}`;

/** An in-progress SIP login handover between an admin's app and a member's app. */
interface Provisioning {
  serverId: string;
  admin: string;
  adminSocket: string;
  member: string;
  /** The member device that answered first; others are ignored */
  memberSocket?: string;
  expires: number;
}

interface ActiveCall {
  a: string;
  b: string;
  accepted: boolean;
}

export class Realtime {
  readonly io: IO;
  /** userId -> number of connected sockets */
  private online = new Map<string, number>();
  /** Peer-to-peer (mesh) voice: channelId -> (userId -> member) */
  private voice = new Map<string, Map<string, VoiceMember>>();
  /** Media-server voice (SIP + app users in one room) */
  readonly bridge: VoiceBridge;
  /** socketId -> voice channel it is in */
  private socketVoice = new Map<string, string>();
  private calls = new Map<string, ActiveCall>();
  private provisions = new Map<string, Provisioning>();

  constructor(http: HttpServer) {
    this.bridge = new VoiceBridge((room, _members) => {
      void this.onBridgeRoomChange(room);
    });
    this.io = new Server(http, {
      cors: { origin: config.corsOrigins, credentials: true },
      maxHttpBufferSize: 64 * 1024,
    });

    this.io.use(async (socket, next) => {
      const token = (socket.handshake.auth as { token?: string })?.token ?? '';
      const user = await userForToken(token);
      if (!user) return next(new Error('unauthorized'));
      const userId = user.id;
      // Load everything the connection needs up front, so no event arrives before handlers exist.
      const memberships = await db.member.findMany({ where: { userId }, select: { serverId: true } });
      const data = (socket as Sock).data;
      data.user = toPublicUser(user);
      data.serverIds = memberships.map((m) => m.serverId);
      data.contacts = await contactIds(userId);
      next();
    });

    this.io.on('connection', (s) => this.onConnection(s as Sock));
  }

  /** Live numbers for the control panel. */
  stats() {
    let meshVoice = 0;
    for (const m of this.voice.values()) meshVoice += m.size;
    return {
      onlineUsers: [...this.online.values()].filter((n) => n > 0).length,
      connections: [...this.online.values()].reduce((a, b) => a + b, 0),
      activeCalls: [...this.calls.values()].filter((c) => c.accepted).length,
      meshVoiceUsers: meshVoice,
      ...this.bridge.stats(),
    };
  }

  /** Drops every connection a user has (after a suspend or "sign out everywhere"). */
  disconnectUser(userId: string) {
    this.io.in(userRoom(userId)).disconnectSockets(true);
  }

  /** After a group is deleted, members reconnect so their live state forgets it. */
  disconnectServer(serverId: string) {
    this.io.in(serverRoom(serverId)).disconnectSockets(true);
  }

  isOnline(userId: string) {
    return (this.online.get(userId) ?? 0) > 0;
  }

  toServer<E extends keyof ServerToClientEvents>(serverId: string, event: E, ...args: Parameters<ServerToClientEvents[E]>) {
    this.io.to(serverRoom(serverId)).emit(event, ...args);
  }

  /** After someone leaves a group, their open sockets stop getting its events. */
  leaveServerRoom(userId: string, serverId: string) {
    this.io.in(userRoom(userId)).socketsLeave(serverRoom(serverId));
  }

  /** Called after a user creates or joins a server, so their open sockets get its events. */
  joinServerRoom(userId: string, serverId: string) {
    this.io.in(userRoom(userId)).socketsJoin(serverRoom(serverId));
  }

  private onConnection(socket: Sock) {
    const me = socket.data.user;
    // Per-connection flood protection: each event type gets its own budget.
    const limit = rateLimiter({
      'message:send': [10, 10_000],
      typing: [10, 10_000],
      'call:invite': [5, 60_000],
      'voice:join': [10, 60_000],
      'prov:start': [10, 60_000],
      'prov:revoke': [20, 60_000],
      'prov:pending': [5, 60_000],
      'rtc:signal': [400, 10_000],
    });
    socket.use(([event], next) => (limit(String(event)) ? next() : next(new Error('rate limited'))));
    socket.on('error', () => socket.emit('error:message', { message: 'Slow down a little.' }));
    socket.join(userRoom(me.id));

    const { serverIds, contacts } = socket.data;
    for (const id of serverIds) socket.join(serverRoom(id));

    // Presence
    const wasOnline = this.isOnline(me.id);
    this.online.set(me.id, (this.online.get(me.id) ?? 0) + 1);
    if (!wasOnline) {
      for (const id of contacts) this.io.to(userRoom(id)).emit('presence:update', { userId: me.id, status: 'online' });
    }
    socket.emit('presence:snapshot', { online: [...contacts].filter((id) => this.isOnline(id)) });
    void this.sendVoiceSnapshot(socket, serverIds);

    // ---- Chat ----------------------------------------------------------------
    socket.on('message:send', async ({ channelId, content }, ack) => {
      try {
        const text = String(content ?? '').trim();
        if (!text) return ack({ ok: false, error: 'Message is empty.' });
        if (text.length > 4000) return ack({ ok: false, error: 'Messages can be up to 4000 characters.' });
        const channel = await channelForUser(me.id, channelId);
        if (!channel || channel.kind === 'voice') return ack({ ok: false, error: 'You cannot post here.' });
        const msg = await db.message.create({
          data: { channelId, authorId: me.id, content: text },
          include: { author: true },
        });
        this.deliver(channel, 'message:new', toMessage(msg));
        ack({ ok: true });
      } catch (e) {
        ack({ ok: false, error: 'Could not send the message.' });
      }
    });

    socket.on('typing', async ({ channelId }) => {
      const channel = await channelForUser(me.id, channelId);
      if (!channel || channel.kind === 'voice') return;
      if (channel.serverId) socket.to(serverRoom(channel.serverId)).emit('typing', { channelId, user: me });
      else for (const p of channel.participants) if (p.userId !== me.id) this.io.to(userRoom(p.userId)).emit('typing', { channelId, user: me });
    });

    // ---- Direct 1:1 calls (in-app WebRTC) -----------------------------------
    socket.on('call:invite', async ({ callId, to }, ack) => {
      if (typeof callId !== 'string' || !callId || this.calls.has(callId)) return ack({ ok: false, error: 'Bad call id.' });
      if (!(await contactIds(me.id)).has(to)) return ack({ ok: false, error: 'You can only call people you share a server with.' });
      if (!this.isOnline(to)) return ack({ ok: false, error: 'They are offline.' });
      this.calls.set(callId, { a: me.id, b: to, accepted: false });
      this.io.to(userRoom(to)).emit('call:incoming', { callId, from: me, to });
      ack({ ok: true });
      // Ring for at most 45 seconds.
      setTimeout(() => {
        const c = this.calls.get(callId);
        if (c && !c.accepted) {
          this.calls.delete(callId);
          this.io.to(userRoom(c.a)).to(userRoom(c.b)).emit('call:ended', { callId, by: c.b });
        }
      }, 45_000);
    });

    socket.on('call:accept', ({ callId }) => {
      const c = this.calls.get(callId);
      if (!c || c.b !== me.id) return;
      c.accepted = true;
      this.io.to(userRoom(c.a)).emit('call:accepted', { callId, by: me.id });
      // Tell the callee's other devices to stop ringing.
      socket.to(userRoom(me.id)).emit('call:ended', { callId, by: me.id });
    });

    socket.on('call:decline', ({ callId }) => {
      const c = this.calls.get(callId);
      if (!c || c.b !== me.id) return;
      this.calls.delete(callId);
      this.io.to(userRoom(c.a)).emit('call:declined', { callId, by: me.id });
      socket.to(userRoom(me.id)).emit('call:ended', { callId, by: me.id });
    });

    socket.on('call:end', async ({ callId, durationSec, dmChannelId }) => {
      const c = this.calls.get(callId);
      if (!c || (c.a !== me.id && c.b !== me.id)) return;
      this.calls.delete(callId);
      const other = c.a === me.id ? c.b : c.a;
      this.io.to(userRoom(other)).to(userRoom(me.id)).emit('call:ended', { callId, by: me.id });
      if (dmChannelId) await this.logCall(dmChannelId, c, durationSec);
    });

    // ---- WebRTC signaling relay ----------------------------------------------
    socket.on('rtc:signal', (signal) => {
      if (!signal || typeof signal.to !== 'string' || typeof signal.callId !== 'string') return;
      if (signal.description && (typeof signal.description.sdp !== 'string' || signal.description.sdp.length > 20_000)) return;
      const allowed = signal.channelId
        ? this.voice.get(signal.channelId)?.has(me.id) && this.voice.get(signal.channelId)?.has(signal.to)
        : (() => {
            const c = this.calls.get(signal.callId);
            return !!c && ((c.a === me.id && c.b === signal.to) || (c.b === me.id && c.a === signal.to));
          })();
      if (!allowed) return;
      this.io.to(userRoom(signal.to)).emit('rtc:signal', {
        callId: signal.callId,
        channelId: signal.channelId,
        to: signal.to,
        from: me.id,
        description: signal.description ? { type: signal.description.type, sdp: signal.description.sdp } : undefined,
        candidate: signal.candidate,
      });
    });

    // ---- Voice channels (peer-to-peer mesh) ----------------------------------
    socket.on('voice:join', async (channelId, ack) => {
      const channel = await channelForUser(me.id, channelId);
      if (!channel || channel.kind !== 'voice' || !channel.serverId) return ack({ ok: false, error: 'Voice channel not found.' });
      const room = this.voice.get(channelId) ?? new Map<string, VoiceMember>();
      if (!room.has(me.id) && room.size >= config.maxVoiceParticipants) {
        return ack({ ok: false, error: `This channel is full (${config.maxVoiceParticipants} people).` });
      }
      this.leaveVoice(socket);
      const existing = [...room.values()].filter((u) => u.id !== me.id);
      room.set(me.id, { ...me, via: 'p2p' });
      this.voice.set(channelId, room);
      this.socketVoice.set(socket.id, channelId);
      socket.join(voiceRoom(channelId));
      socket.to(voiceRoom(channelId)).emit('voice:peer-joined', { channelId, user: me });
      await this.emitVoiceState(channelId);
      ack({ ok: true, users: existing });
    });

    socket.on('voice:leave', () => this.leaveVoice(socket));

    // ---- Admin-assigned SIP logins ---------------------------------------------
    // The server checks who may do what and passes WebRTC signaling between the two
    // apps. The SIP details themselves go over an encrypted peer-to-peer data channel:
    // they never reach, pass through, or get stored on this server.
    socket.on('prov:start', async ({ serverId, to }, ack) => {
      try {
        if (typeof serverId !== 'string' || typeof to !== 'string' || to === me.id) return ack({ ok: false, error: 'Pick another member.' });
        if (!isAdminRole(await roleIn(me.id, serverId))) return ack({ ok: false, error: 'Only admins can assign SIP logins.' });
        if (!(await roleIn(to, serverId))) return ack({ ok: false, error: 'They are not in this server.' });
        if (!this.isOnline(to)) return ack({ ok: false, error: 'They need to be online to receive a SIP login.' });
        const server = await db.server.findUniqueOrThrow({ where: { id: serverId }, select: { name: true } });
        this.expireProvisions();
        const provisionId = crypto.randomUUID();
        this.provisions.set(provisionId, { serverId, admin: me.id, adminSocket: socket.id, member: to, expires: Date.now() + 120_000 });
        // A new login replaces any delete that was still waiting.
        await db.pendingSipWipe.deleteMany({ where: { userId: to, serverId } });
        this.io.to(userRoom(to)).emit('prov:request', { provisionId, serverId, serverName: server.name, from: me });
        ack({ ok: true, provisionId });
      } catch {
        ack({ ok: false, error: 'Could not start the transfer.' });
      }
    });

    socket.on('prov:signal', (sig) => {
      const p = sig && typeof sig.provisionId === 'string' ? this.provisions.get(sig.provisionId) : undefined;
      if (!p || p.expires < Date.now()) return;
      if (sig.description && (typeof sig.description.sdp !== 'string' || sig.description.sdp.length > 20_000)) return;
      const clean = {
        provisionId: sig.provisionId,
        description: sig.description ? { type: sig.description.type, sdp: sig.description.sdp } : undefined,
        candidate: sig.candidate,
      };
      if (socket.id === p.adminSocket) {
        if (p.memberSocket) this.io.to(p.memberSocket).emit('prov:signal', clean);
        else this.io.to(userRoom(p.member)).emit('prov:signal', clean);
      } else if (me.id === p.member) {
        p.memberSocket ??= socket.id;
        if (p.memberSocket !== socket.id) return;
        this.io.to(p.adminSocket).emit('prov:signal', clean);
      }
    });

    socket.on('prov:finish', ({ provisionId }) => {
      const p = this.provisions.get(provisionId);
      if (!p || (socket.id !== p.adminSocket && socket.id !== p.memberSocket)) return;
      this.provisions.delete(provisionId);
      const other = socket.id === p.adminSocket ? (p.memberSocket ?? userRoom(p.member)) : p.adminSocket;
      this.io.to(other).emit('prov:cancelled', { provisionId });
    });

    socket.on('prov:revoke', async ({ serverId, to }, ack) => {
      try {
        if (!isAdminRole(await roleIn(me.id, serverId))) return ack({ ok: false, error: 'Only admins can remove SIP logins.' });
        if (!(await roleIn(to, serverId))) return ack({ ok: false, error: 'They are not in this server.' });
        // Stored until their app confirms. Contains no SIP data, only who and which server.
        await db.pendingSipWipe.upsert({
          where: { userId_serverId: { userId: to, serverId } },
          create: { userId: to, serverId },
          update: { createdAt: new Date() },
        });
        this.io.to(userRoom(to)).emit('prov:wipe', { serverId });
        ack({ ok: true, delivered: this.isOnline(to) });
      } catch {
        ack({ ok: false, error: 'Could not remove the login.' });
      }
    });

    socket.on('prov:wiped', async ({ serverId }) => {
      if (typeof serverId === 'string') await db.pendingSipWipe.deleteMany({ where: { userId: me.id, serverId } }).catch(() => {});
    });

    // Deliver deletes that were waiting while this user was offline (the app asks once it is listening).
    socket.on('prov:pending', async () => {
      const rows = await db.pendingSipWipe.findMany({ where: { userId: me.id } });
      for (const r of rows) socket.emit('prov:wipe', { serverId: r.serverId });
    });

    socket.on('disconnect', () => {
      this.leaveVoice(socket);
      const n = (this.online.get(me.id) ?? 1) - 1;
      if (n > 0) {
        this.online.set(me.id, n);
        return;
      }
      this.online.delete(me.id);
      for (const id of contacts) this.io.to(userRoom(id)).emit('presence:update', { userId: me.id, status: 'offline' });
      for (const [callId, c] of this.calls) {
        if (c.a === me.id || c.b === me.id) {
          this.calls.delete(callId);
          const other = c.a === me.id ? c.b : c.a;
          this.io.to(userRoom(other)).emit('call:ended', { callId, by: me.id });
        }
      }
    });
  }

  private expireProvisions() {
    const now = Date.now();
    for (const [id, p] of this.provisions) if (p.expires < now) this.provisions.delete(id);
  }

  private async sendVoiceSnapshot(socket: Sock, serverIds: string[]) {
    const channels = await db.channel.findMany({ where: { kind: 'voice', serverId: { in: serverIds } }, select: { id: true, sipKey: true } });
    for (const ch of channels) {
      const users = await this.voiceMembers(ch.id, ch.sipKey);
      if (users.length) socket.emit('voice:state', { channelId: ch.id, users });
    }
  }

  private async leaveVoice(socket: Sock) {
    const channelId = this.socketVoice.get(socket.id);
    if (!channelId) return;
    this.socketVoice.delete(socket.id);
    socket.leave(voiceRoom(channelId));
    const room = this.voice.get(channelId);
    const me = socket.data.user;
    if (!room) return;
    room.delete(me.id);
    if (room.size === 0) this.voice.delete(channelId);
    this.io.to(voiceRoom(channelId)).emit('voice:peer-left', { channelId, userId: me.id });
    await this.emitVoiceState(channelId);
  }

  /** Everyone in a voice channel, whichever way they are connected. */
  async voiceMembers(channelId: string, sipKey?: string | null): Promise<VoiceMember[]> {
    const mesh = [...(this.voice.get(channelId)?.values() ?? [])];
    if (sipKey === undefined) sipKey = (await db.channel.findUnique({ where: { id: channelId }, select: { sipKey: true } }))?.sipKey;
    const bridged = sipKey ? this.bridge.membersOf(this.bridge.roomName(sipKey)) : [];
    const seen = new Set(bridged.map((m) => m.id));
    return [...bridged, ...mesh.filter((m) => !seen.has(m.id))];
  }

  async emitVoiceState(channelId: string) {
    const ch = await db.channel.findUnique({ where: { id: channelId }, select: { serverId: true, sipKey: true } });
    if (!ch?.serverId) return;
    this.toServer(ch.serverId, 'voice:state', { channelId, users: await this.voiceMembers(channelId, ch.sipKey) });
  }

  private async onBridgeRoomChange(room: string) {
    const ch = await db.channel.findUnique({ where: { sipKey: room.slice(ROOM_PREFIX.length) }, select: { id: true } });
    if (ch) await this.emitVoiceState(ch.id);
  }

  private deliver(
    channel: { serverId: string | null; participants: { userId: string }[] },
    event: 'message:new',
    payload: Parameters<ServerToClientEvents['message:new']>[0],
  ) {
    if (channel.serverId) this.io.to(serverRoom(channel.serverId)).emit(event, payload);
    else this.io.to(channel.participants.map((p) => userRoom(p.userId))).emit(event, payload);
  }

  private async logCall(dmChannelId: string, call: ActiveCall, durationSec?: number) {
    const channel = await channelForUser(call.a, dmChannelId);
    if (!channel || channel.kind !== 'dm' || !channel.participants.some((p) => p.userId === call.b)) return;
    const secs = Math.max(0, Math.round(Number(durationSec) || 0));
    const content = call.accepted && secs > 0
      ? `Call ended · ${Math.floor(secs / 60)}m ${secs % 60}s · direct`
      : 'Missed call';
    const msg = await db.message.create({
      data: { channelId: dmChannelId, authorId: call.a, content, kind: 'call' },
      include: { author: true },
    });
    this.deliver(channel, 'message:new', toMessage(msg));
  }
}

/** Fixed-window counter per event name: [max events, window in ms]. */
function rateLimiter(rules: Record<string, [number, number]>) {
  const windows = new Map<string, { start: number; count: number }>();
  return (event: string) => {
    const rule = rules[event];
    if (!rule) return true;
    const now = Date.now();
    const w = windows.get(event);
    if (!w || now - w.start > rule[1]) {
      windows.set(event, { start: now, count: 1 });
      return true;
    }
    w.count += 1;
    return w.count <= rule[0];
  };
}
