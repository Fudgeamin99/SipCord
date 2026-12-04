import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { io as connect, type Socket } from 'socket.io-client';
import type { AddressInfo } from 'node:net';

const uniq = Date.now().toString(36);
const opEmail = `op-${uniq}@test.dev`;
process.env.NODE_ENV = 'test';
process.env.OPERATOR_EMAILS = `someone-else@test.dev, ${opEmail.toUpperCase()}`;

let base = '';
let close: () => Promise<void>;
let db: typeof import('./db').db;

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

const register = (email: string, name: string) => api('/api/auth/register', { body: { email, password: 'password123', displayName: name } });

beforeAll(async () => {
  const { buildApp } = await import('./app');
  db = (await import('./db')).db;
  const { app } = await buildApp();
  await app.listen({ port: 0, host: '127.0.0.1' });
  base = `http://127.0.0.1:${(app.server.address() as AddressInfo).port}`;
  close = async () => {
    await db.setting.deleteMany({ where: { key: 'signupsOpen' } });
    await app.close();
    await db.$disconnect();
  };
});
afterAll(() => close());

describe('server control panel', () => {
  let op: any;
  let carol: any;

  it('only lets operators in', async () => {
    op = (await register(opEmail, 'Operator')).body;
    carol = (await register(`carol-${uniq}@test.dev`, 'Carol')).body;
    expect((await api('/api/me', { token: op.token })).body.isOperator).toBe(true);
    expect((await api('/api/me', { token: carol.token })).body.isOperator).toBe(false);
    expect((await api('/api/operator/overview', { token: carol.token })).status).toBe(403);
    expect((await api('/api/operator/overview')).status).toBe(401);
    const o = await api('/api/operator/overview', { token: op.token });
    expect(o.status).toBe(200);
    expect(o.body.health.database.ok).toBe(true);
    expect(o.body.totals.users).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(o.body)).not.toMatch(/passwordHash|secret/i);
  });

  it('lists people and groups without private data', async () => {
    await api('/api/servers', { token: carol.token, body: { name: `Carol's ${uniq}`, template: 'friends' } });
    const users = await api(`/api/operator/users?q=${uniq}`, { token: op.token });
    expect(users.body.users.map((u: any) => u.displayName).sort()).toEqual(['Carol', 'Operator']);
    expect(JSON.stringify(users.body)).not.toMatch(/passwordHash|tokenVersion|publicSipUri/);
    const groups = await api(`/api/operator/groups?q=${uniq}`, { token: op.token });
    expect(groups.body.groups[0]).toMatchObject({ owner: 'Carol', members: 1 });
  });

  it('suspends an account: live connection dropped, old token and sign-in refused, then restored', async () => {
    const s: Socket = connect(base, { auth: { token: carol.token }, transports: ['websocket'] });
    await new Promise<void>((r) => s.on('connect', () => r()));
    const dropped = new Promise<void>((r) => s.on('disconnect', () => r()));
    expect((await api(`/api/operator/users/${carol.user.id}/suspend`, { token: op.token, body: { suspended: true } })).status).toBe(200);
    await dropped;
    s.close();
    expect((await api('/api/me', { token: carol.token })).status).toBe(401);
    const login = await api('/api/auth/login', { body: { email: `carol-${uniq}@test.dev`, password: 'password123' } });
    expect(login.status).toBe(403);
    await api(`/api/operator/users/${carol.user.id}/suspend`, { token: op.token, body: { suspended: false } });
    const again = await api('/api/auth/login', { body: { email: `carol-${uniq}@test.dev`, password: 'password123' } });
    expect(again.status).toBe(200);
    carol = again.body;
  });

  it('signs someone out everywhere and protects operator accounts', async () => {
    await api(`/api/operator/users/${carol.user.id}/sign-out`, { token: op.token, body: {} });
    expect((await api('/api/me', { token: carol.token })).status).toBe(401);
    const self = await api(`/api/operator/users/${op.user.id}/suspend`, { token: op.token, body: { suspended: true } });
    expect(self.status).toBe(400);
  });

  it('closes sign-ups (operators can still register) and deletes a group', async () => {
    await api('/api/operator/settings', { method: 'PUT', token: op.token, body: { signupsOpen: false } });
    expect((await register(`dave-${uniq}@test.dev`, 'Dave')).status).toBe(403);
    expect((await register('someone-else@test.dev', 'Other op')).status).not.toBe(403);
    await api('/api/operator/settings', { method: 'PUT', token: op.token, body: { signupsOpen: true } });
    const groups = await api(`/api/operator/groups?q=${uniq}`, { token: op.token });
    const id = groups.body.groups[0].id;
    expect((await api(`/api/operator/groups/${id}`, { method: 'DELETE', token: op.token })).status).toBe(200);
    expect(await db.server.count({ where: { id } })).toBe(0);
    await db.user.deleteMany({ where: { email: 'someone-else@test.dev' } });
  });
});
