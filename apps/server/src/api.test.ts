import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import type { AddressInfo } from 'node:net';
import { buildApp } from './app';
import { db } from './db';

process.env.NODE_ENV = 'test';
let base = '';
let close: () => Promise<void>;
const sockets: Socket[] = [];
const uniq = Date.now().toString(36);

async function api(path: string, opts: { method?: string; token?: string; body?: unknown } = {}) {
  const res = await fetch(base + path, {
    method: opts.method ?? (opts.body ? 'POST' : 'GET'),
    headers: {
      ...(opts.body ? { 'content-type': 'application/json' } : {}),
      ...(opts.token ? { authorization: `Bearer ${opts.token}` } : {}),
    },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: (await res.json()) as any };
}

function socketFor(token: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const s = connect(base, { auth: { token }, transports: ['websocket'] });
    sockets.push(s);
    s.on('connect', () => resolve(s));
    s.on('connect_error', reject);
  });
}

const next = <T>(s: Socket, ev: string) => new Promise<T>((r) => s.once(ev, r));

beforeAll(async () => {
  const { app } = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  close = async () => {
    sockets.forEach((s) => s.close());
    await app.close();
    await db.$disconnect();
  };
});
afterAll(() => close());

describe('SipCord API', () => {
  let alice: { token: string; user: any };
  let bob: { token: string; user: any };
  let server: any;

  it('registers and signs in', async () => {
    const a = await api('/api/auth/register', { body: { email: `alice-${uniq}@test.dev`, password: 'password123', displayName: 'Alice' } });
    expect(a.status).toBe(200);
    alice = a.body;
    bob = (await api('/api/auth/register', { body: { email: `bob-${uniq}@test.dev`, password: 'password123', displayName: 'Bob' } })).body;
    const login = await api('/api/auth/login', { body: { email: `alice-${uniq}@test.dev`, password: 'password123' } });
    expect(login.status).toBe(200);
    const bad = await api('/api/auth/login', { body: { email: `alice-${uniq}@test.dev`, password: 'wrongpass1' } });
    expect(bad.status).toBe(401);
    expect((await api('/api/servers')).status).toBe(401);
  });

  it('saves a public SIP address and rejects a bad one', async () => {
    const ok = await api('/api/me', { method: 'PATCH', token: bob.token, body: { publicSipUri: 'sip:1077@pbx.example.com' } });
    expect(ok.body.user.publicSipUri).toBe('sip:1077@pbx.example.com');
    const bad = await api('/api/me', { method: 'PATCH', token: bob.token, body: { publicSipUri: 'not a uri' } });
    expect(bad.status).toBe(400);
  });

  it('creates a server from a template and joins by invite', async () => {
    const r = await api('/api/servers', { token: alice.token, body: { name: 'Game Squad', template: 'friends' } });
    server = r.body.server;
    expect(server.channels.map((c: any) => c.kind)).toEqual(['text', 'voice']);
    expect((await api(`/api/servers/${server.id}`, { token: bob.token })).status).toBe(404);
    const joined = await api(`/api/invites/${server.inviteCode}/join`, { token: bob.token, body: {} });
    expect(joined.body.server.members).toHaveLength(2);
  });

  it('delivers chat messages in real time and stores them', async () => {
    const [sa, sb] = [await socketFor(alice.token), await socketFor(bob.token)];
    const general = server.channels.find((c: any) => c.kind === 'text');
    const received = next<any>(sb, 'message:new');
    const ack = await sa.emitWithAck('message:send', { channelId: general.id, content: 'hello bob' });
    expect(ack.ok).toBe(true);
    expect((await received).content).toBe('hello bob');
    const history = await api(`/api/channels/${general.id}/messages`, { token: bob.token });
    expect(history.body.messages.at(-1).content).toBe('hello bob');
  });

  it('posts a join message, and handles replies, reactions, edits, pins and deletes', async () => {
    const [sa, sb] = [await socketFor(alice.token), await socketFor(bob.token)];
    const general = server.channels.find((c: any) => c.kind === 'text');
    const history = (await api(`/api/channels/${general.id}/messages`, { token: alice.token })).body.messages;
    expect(history.some((m: any) => m.kind === 'join' && m.author.id === bob.user.id)).toBe(true);

    const first = history.at(-1);
    const gotReply = next<any>(sa, 'message:new');
    expect((await sb.emitWithAck('message:send', { channelId: general.id, content: 'replying', replyToId: first.id })).ok).toBe(true);
    const reply = await gotReply;
    expect(reply.replyTo.id).toBe(first.id);

    // Reactions: emoji only, toggled per person
    expect((await sb.emitWithAck('message:react', { messageId: first.id, emoji: 'hello', on: true })).ok).toBe(false);
    const reacted = next<any>(sa, 'message:updated');
    expect((await sb.emitWithAck('message:react', { messageId: first.id, emoji: '👍', on: true })).ok).toBe(true);
    expect((await reacted).reactions).toEqual([{ emoji: '👍', userIds: [bob.user.id] }]);
    const unreacted = next<any>(sa, 'message:updated');
    await sb.emitWithAck('message:react', { messageId: first.id, emoji: '👍', on: false });
    expect((await unreacted).reactions).toEqual([]);

    // Only the author edits
    expect((await sb.emitWithAck('message:edit', { messageId: first.id, content: 'hacked' })).ok).toBe(false);
    const edited = next<any>(sb, 'message:updated');
    expect((await sa.emitWithAck('message:edit', { messageId: first.id, content: 'hello bob!' })).ok).toBe(true);
    expect((await edited).editedAt).toBeTruthy();

    // Only the owner/admins pin in a group
    expect((await sb.emitWithAck('message:pin', { messageId: first.id, pinned: true })).ok).toBe(false);
    expect((await sa.emitWithAck('message:pin', { messageId: first.id, pinned: true })).ok).toBe(true);
    const pins = await api(`/api/channels/${general.id}/pins`, { token: bob.token });
    expect(pins.body.messages.map((m: any) => m.id)).toEqual([first.id]);

    // Bob can't delete Alice's message; Alice (owner) can delete Bob's
    expect((await sb.emitWithAck('message:delete', { messageId: first.id })).ok).toBe(false);
    const deleted = next<any>(sb, 'message:deleted');
    expect((await sa.emitWithAck('message:delete', { messageId: reply.id })).ok).toBe(true);
    expect((await deleted).messageId).toBe(reply.id);
  });

  it('keeps GIFs off when no GIF key is set', async () => {
    expect((await api('/api/features', { token: alice.token })).body).toEqual({ gifs: false });
    expect((await api('/api/gifs?q=cat', { token: alice.token })).status).toBe(404);
  });

  it('rings, accepts and relays signaling for a direct call', async () => {
    const [sa, sb] = [await socketFor(alice.token), await socketFor(bob.token)];
    const incoming = next<any>(sb, 'call:incoming');
    const ack = await sa.emitWithAck('call:invite', { callId: `c-${uniq}`, to: bob.user.id });
    expect(ack.ok).toBe(true);
    expect((await incoming).from.displayName).toBe('Alice');
    const accepted = next<any>(sa, 'call:accepted');
    sb.emit('call:accept', { callId: `c-${uniq}`, to: alice.user.id });
    await accepted;
    const signal = next<any>(sb, 'rtc:signal');
    sa.emit('rtc:signal', { callId: `c-${uniq}`, to: bob.user.id, description: { type: 'offer', sdp: 'x' } });
    expect((await signal).from).toBe(alice.user.id);
  });

  it('opens a DM and keeps strangers out', async () => {
    const dm = await api('/api/dms', { token: alice.token, body: { userId: bob.user.id } });
    expect(dm.body.dm.participants).toHaveLength(2);
    const again = await api('/api/dms', { token: bob.token, body: { userId: alice.user.id } });
    expect(again.body.dm.id).toBe(dm.body.dm.id);
    const eve = (await api('/api/auth/register', { body: { email: `eve-${uniq}@test.dev`, password: 'password123', displayName: 'Eve' } })).body;
    expect((await api(`/api/channels/${dm.body.dm.id}/messages`, { token: eve.token })).status).toBe(404);
    expect((await api('/api/dms', { token: eve.token, body: { userId: alice.user.id } })).status).toBe(403);
  });

  it('lets members join a voice channel and see each other', async () => {
    const [sa, sb] = [await socketFor(alice.token), await socketFor(bob.token)];
    const voice = server.channels.find((c: any) => c.kind === 'voice');
    const first = await sa.emitWithAck('voice:join', voice.id);
    expect(first).toMatchObject({ ok: true, users: [] });
    const peerJoined = next<any>(sa, 'voice:peer-joined');
    const second = await sb.emitWithAck('voice:join', voice.id);
    expect(second.users.map((u: any) => u.id)).toEqual([alice.user.id]);
    expect((await peerJoined).user.id).toBe(bob.user.id);
  });

  it('rejects forged tokens and throttles password guessing', async () => {
    expect((await api('/api/me', { token: alice.token + 'x' })).status).toBe(401);
    const statuses: number[] = [];
    for (let i = 0; i < 12; i++) {
      statuses.push((await api('/api/auth/login', { body: { email: `nobody-${uniq}@test.dev`, password: 'guess-' + i } })).status);
    }
    expect(statuses.slice(0, 5).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it('lets only the owner make admins', async () => {
    const detail = (await api(`/api/servers/${server.id}`, { token: alice.token })).body.server;
    expect(detail.members.find((m: any) => m.id === alice.user.id).role).toBe('owner');
    expect((await api(`/api/servers/${server.id}/members/${alice.user.id}`, { method: 'PATCH', token: bob.token, body: { role: 'member' } })).status).toBe(403);
    expect((await api(`/api/servers/${server.id}/members/${alice.user.id}`, { method: 'PATCH', token: alice.token, body: { role: 'member' } })).status).toBe(400);
    const sb = await socketFor(bob.token);
    const roleEvt = next<any>(sb, 'member:role');
    expect((await api(`/api/servers/${server.id}/members/${bob.user.id}`, { method: 'PATCH', token: alice.token, body: { role: 'admin' } })).status).toBe(200);
    expect((await roleEvt).role).toBe('admin');
    await api(`/api/servers/${server.id}/members/${bob.user.id}`, { method: 'PATCH', token: alice.token, body: { role: 'member' } });
  });

  it('lets the owner rename a group and reset its invite, and members leave', async () => {
    const g = (await api('/api/servers', { token: alice.token, body: { name: 'Book Club', template: 'friends' } })).body.server;
    await api(`/api/invites/${g.inviteCode}/join`, { token: bob.token, body: {} });
    const sb = await socketFor(bob.token);
    expect((await api(`/api/servers/${g.id}`, { method: 'PATCH', token: bob.token, body: { name: 'Mine now' } })).status).toBe(403);
    const updated = next<any>(sb, 'server:updated');
    expect((await api(`/api/servers/${g.id}`, { method: 'PATCH', token: alice.token, body: { name: 'Reading Club' } })).status).toBe(200);
    expect((await updated).name).toBe('Reading Club');
    expect((await api(`/api/servers/${g.id}/invite`, { token: bob.token, body: {} })).status).toBe(403);
    const reset = await api(`/api/servers/${g.id}/invite`, { token: alice.token, body: {} });
    expect(reset.body.server.inviteCode).not.toBe(g.inviteCode);
    expect((await api(`/api/invites/${g.inviteCode}`, { token: bob.token })).status).toBe(404);
    expect((await api(`/api/servers/${g.id}/leave`, { token: alice.token, body: {} })).status).toBe(400);
    const sa = await socketFor(alice.token);
    const left = next<any>(sa, 'member:left');
    expect((await api(`/api/servers/${g.id}/leave`, { token: bob.token, body: {} })).status).toBe(200);
    expect((await left).userId).toBe(bob.user.id);
    expect((await api(`/api/servers/${g.id}`, { token: bob.token })).status).not.toBe(200);
    sa.close();
    sb.close();
  });

  it('lets only the owner rename and delete channels', async () => {
    const g = (await api('/api/servers', { token: alice.token, body: { name: 'Channels', template: 'team' } })).body.server;
    await api(`/api/invites/${g.inviteCode}/join`, { token: bob.token, body: {} });
    const detail = (await api(`/api/servers/${g.id}`, { token: alice.token })).body.server;
    const text = detail.channels.filter((c: any) => c.kind === 'text');
    const sb = await socketFor(bob.token);
    expect((await api(`/api/servers/${g.id}/channels/${text[0].id}`, { method: 'PATCH', token: bob.token, body: { name: 'x' } })).status).toBe(403);
    const upd = next<any>(sb, 'channel:updated');
    const r = await api(`/api/servers/${g.id}/channels/${text[0].id}`, { method: 'PATCH', token: alice.token, body: { name: 'News And Stuff' } });
    expect(r.body.channel.name).toBe('news-and-stuff');
    expect((await upd).id).toBe(text[0].id);
    expect((await api(`/api/servers/${g.id}/channels/${text[0].id}`, { method: 'DELETE', token: bob.token })).status).toBe(403);
    const del = next<any>(sb, 'channel:deleted');
    expect((await api(`/api/servers/${g.id}/channels/${text[0].id}`, { method: 'DELETE', token: alice.token })).status).toBe(200);
    expect((await del).channelId).toBe(text[0].id);
    for (const c of text.slice(1, -1)) await api(`/api/servers/${g.id}/channels/${c.id}`, { method: 'DELETE', token: alice.token });
    const last = text[text.length - 1];
    expect((await api(`/api/servers/${g.id}/channels/${last.id}`, { method: 'DELETE', token: alice.token })).status).toBe(400);
  });

  it('lets members set a nickname for one group', async () => {
    const g = (await api('/api/servers', { token: alice.token, body: { name: 'Nicknames', template: 'empty' } })).body.server;
    await api(`/api/invites/${g.inviteCode}/join`, { token: bob.token, body: {} });
    const sa = await socketFor(alice.token);
    const evt = next<any>(sa, 'member:nickname');
    expect((await api(`/api/servers/${g.id}/me`, { method: 'PATCH', token: bob.token, body: { nickname: '  Bobby  ' } })).body.nickname).toBe('Bobby');
    expect(await evt).toMatchObject({ userId: bob.user.id, nickname: 'Bobby' });
    const detail = (await api(`/api/servers/${g.id}`, { token: alice.token })).body.server;
    expect(detail.members.find((m: any) => m.id === bob.user.id).nickname).toBe('Bobby');
    expect((await api(`/api/servers/${g.id}/me`, { method: 'PATCH', token: bob.token, body: { nickname: '' } })).body.nickname).toBeNull();
    expect((await api(`/api/servers/${g.id}/me`, { method: 'PATCH', token: bob.token, body: { nickname: 'x'.repeat(33) } })).status).toBe(400);
  });

  it('lets only the owner delete a group', async () => {
    const g = (await api('/api/servers', { token: alice.token, body: { name: 'Short-lived', template: 'friends' } })).body.server;
    await api(`/api/invites/${g.inviteCode}/join`, { token: bob.token, body: {} });
    expect((await api(`/api/servers/${g.id}`, { method: 'DELETE', token: bob.token })).status).toBe(403);
    expect((await api(`/api/servers/${g.id}`, { method: 'DELETE', token: alice.token })).status).toBe(200);
    expect((await api(`/api/servers/${g.id}`, { token: alice.token })).status).not.toBe(200);
    expect((await api(`/api/servers/${g.id}`, { method: 'DELETE', token: alice.token })).status).toBe(404);
  });

  it('hands over a SIP login peer-to-peer: the server only relays signaling', async () => {
    const [sa, sb] = [await socketFor(alice.token), await socketFor(bob.token)];
    // Bob is not an admin
    expect((await sb.emitWithAck('prov:start', { serverId: server.id, to: alice.user.id })).ok).toBe(false);
    const req = next<any>(sb, 'prov:request');
    const start = await sa.emitWithAck('prov:start', { serverId: server.id, to: bob.user.id });
    expect(start.ok).toBe(true);
    const r = await req;
    expect(r).toMatchObject({ provisionId: start.provisionId, serverId: server.id, serverName: 'Game Squad' });
    expect(r.from.id).toBe(alice.user.id);
    const toBob = next<any>(sb, 'prov:signal');
    sa.emit('prov:signal', { provisionId: start.provisionId, description: { type: 'offer', sdp: 'v=0' } });
    expect((await toBob).description.type).toBe('offer');
    const toAlice = next<any>(sa, 'prov:signal');
    sb.emit('prov:signal', { provisionId: start.provisionId, description: { type: 'answer', sdp: 'v=0' } });
    expect((await toAlice).description.type).toBe('answer');
    // Nothing about SIP is stored
    const tables = await db.$queryRawUnsafe<any[]>(`SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND column_name ILIKE '%password%'`);
    expect(tables.map((t) => t.column_name)).toEqual(['passwordHash']);
  });

  it('queues a SIP login delete for an offline member and delivers it on connect', async () => {
    const sa = await socketFor(alice.token);
    sockets.filter((s) => (s as any).auth?.token === bob.token).forEach((s) => s.close());
    await new Promise((r) => setTimeout(r, 200));
    const res = await sa.emitWithAck('prov:revoke', { serverId: server.id, to: bob.user.id });
    expect(res).toMatchObject({ ok: true, delivered: false });
    const sb = connect(base, { auth: { token: bob.token }, transports: ['websocket'] });
    sockets.push(sb);
    await new Promise<void>((r) => sb.on('connect', () => r()));
    const wipeP = next<any>(sb, 'prov:wipe');
    sb.emit('prov:pending');
    const wipe = await wipeP;
    expect(wipe.serverId).toBe(server.id);
    sb.emit('prov:wiped', { serverId: server.id });
    await new Promise((r) => setTimeout(r, 200));
    expect(await db.pendingSipWipe.count({ where: { userId: bob.user.id } })).toBe(0);
  });
});
