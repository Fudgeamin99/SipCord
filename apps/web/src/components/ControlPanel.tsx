import { useCallback, useEffect, useState } from 'react';
import type { PublicUser } from '@app/shared';
import { api } from '../lib/api';

// The server control panel: only shown to the people listed in OPERATOR_EMAILS on the server.

type Check = { ok: boolean; error?: string; detail?: string };
interface Overview {
  version: string;
  uptimeSeconds: number;
  signupsOpen: boolean;
  totals: { users: number; suspended: number; newUsers: number; groups: number; channels: number; messages: number; messagesToday: number };
  live: {
    onlineUsers: number;
    connections: number;
    activeCalls: number;
    meshVoiceUsers: number;
    voiceRooms: number;
    sipVoiceUsers: number;
    appVoiceUsers: number;
  };
  health: { database: Check; voiceServer: Check; sipGateway: Check; turn: Check };
  system: { memoryMb: number; systemMemoryMb: number; freeMemoryMb: number; load: number; cpus: number };
}
interface UserRow {
  id: string;
  email: string;
  displayName: string;
  createdAt: string;
  suspended: boolean;
  groups: number;
  messages: number;
  online: boolean;
  isOperator: boolean;
}
interface GroupRow {
  id: string;
  name: string;
  createdAt: string;
  owner: string;
  ownerEmail: string;
  members: number;
  channels: number;
}

type Tab = 'overview' | 'people' | 'groups' | 'settings';
const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const fmtNum = (n: number) => n.toLocaleString();

function fmtUptime(s: number) {
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}

export function ControlPanel({ me }: { me: PublicUser }) {
  const [tab, setTab] = useState<Tab>('overview');
  const [overview, setOverview] = useState<Overview | null>(null);
  const [error, setError] = useState('');

  const loadOverview = useCallback(async () => {
    try {
      setOverview(await api<Overview>('/api/operator/overview'));
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
    const t = setInterval(loadOverview, 10_000);
    return () => clearInterval(t);
  }, [loadOverview]);

  return (
    <div className="control-panel">
      <header className="main-head">
        <h1>Server control panel</h1>
        {overview && <span className="muted small">SipCord {overview.version} · up {fmtUptime(overview.uptimeSeconds)}</span>}
      </header>
      <div className="control-tabs" role="tablist">
        {(['overview', 'people', 'groups', 'settings'] as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
            {t[0]!.toUpperCase() + t.slice(1)}
          </button>
        ))}
      </div>
      <div className="control-body">
        {error && <p className="banner error" role="alert">{error}</p>}
        {tab === 'overview' && (overview ? <OverviewTab o={overview} /> : <p className="muted">Loading…</p>)}
        {tab === 'people' && <PeopleTab me={me} onChange={loadOverview} />}
        {tab === 'groups' && <GroupsTab onChange={loadOverview} />}
        {tab === 'settings' && overview && <SettingsTab o={overview} onChange={loadOverview} />}
      </div>
    </div>
  );
}

function OverviewTab({ o }: { o: Overview }) {
  const voiceNow = o.live.sipVoiceUsers + o.live.appVoiceUsers + o.live.meshVoiceUsers;
  const tiles: [string, string, string?][] = [
    ['Online now', fmtNum(o.live.onlineUsers), `${fmtNum(o.live.connections)} connections`],
    ['In voice', fmtNum(voiceNow), `${o.live.sipVoiceUsers} SIP · ${o.live.appVoiceUsers} app · ${o.live.meshVoiceUsers} peer-to-peer`],
    ['Direct calls', fmtNum(o.live.activeCalls), 'in progress'],
    ['Accounts', fmtNum(o.totals.users), `${o.totals.newUsers} new today${o.totals.suspended ? ` · ${o.totals.suspended} suspended` : ''}`],
    ['Groups', fmtNum(o.totals.groups), `${fmtNum(o.totals.channels)} channels`],
    ['Messages today', fmtNum(o.totals.messagesToday), `${fmtNum(o.totals.messages)} in total`],
  ];
  const checks: [string, Check][] = [
    ['Database', o.health.database],
    ['Voice server', o.health.voiceServer],
    ['SIP gateway', o.health.sipGateway],
    ['Call relay (TURN)', o.health.turn],
  ];
  const usedPct = Math.round(((o.system.systemMemoryMb - o.system.freeMemoryMb) / o.system.systemMemoryMb) * 100);
  return (
    <>
      <section>
        <h2 className="control-h">Health</h2>
        <ul className="health">
          {checks.map(([name, c]) => (
            <li key={name}>
              <span className={`dot ${c.ok ? 'ok' : c.error?.startsWith('Not set up') ? 'off' : 'bad'}`} aria-hidden />
              <strong>{name}</strong>
              <span className="muted">{c.ok ? c.detail ?? 'Working' : c.error}</span>
            </li>
          ))}
        </ul>
      </section>
      <section>
        <h2 className="control-h">Activity</h2>
        <div className="stat-grid">
          {tiles.map(([label, value, sub]) => (
            <div className="stat-tile" key={label}>
              <span className="muted small">{label}</span>
              <span className="stat-value">{value}</span>
              {sub && <span className="muted small">{sub}</span>}
            </div>
          ))}
        </div>
      </section>
      <section>
        <h2 className="control-h">Machine</h2>
        <p className="muted">
          SipCord is using {o.system.memoryMb} MB of memory. The machine has {fmtNum(o.system.systemMemoryMb)} MB, {usedPct}% in use. Load {o.system.load.toFixed(2)} on {o.system.cpus} CPUs.
        </p>
      </section>
    </>
  );
}

function useList<T>(path: string, key: string) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(0);
  const [rows, setRows] = useState<T[]>([]);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try {
      const r = await api<any>(`${path}?page=${page}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`);
      setRows(r[key]);
      setTotal(r.total);
      setPageSize(r.pageSize);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [path, key, q, page]);
  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);
  const pager = (
    <div className="pager">
      <span className="muted small">{total ? `${page * pageSize + 1}–${Math.min(total, (page + 1) * pageSize)} of ${fmtNum(total)}` : 'None found'}</span>
      <button className="btn small" disabled={page === 0} onClick={() => setPage(page - 1)}>Previous</button>
      <button className="btn small" disabled={(page + 1) * pageSize >= total} onClick={() => setPage(page + 1)}>Next</button>
    </div>
  );
  return { q, setQ: (v: string) => { setQ(v); setPage(0); }, rows, load, pager, error, setError };
}

function PeopleTab({ me, onChange }: { me: PublicUser; onChange: () => void }) {
  const list = useList<UserRow>('/api/operator/users', 'users');
  const [busy, setBusy] = useState('');

  async function act(u: UserRow, what: 'suspend' | 'restore' | 'sign-out') {
    const ask =
      what === 'suspend'
        ? `Suspend ${u.displayName}? They are signed out at once and can't sign in until you restore the account.`
        : what === 'sign-out'
          ? `Sign ${u.displayName} out on every device? They can sign straight back in.`
          : null;
    if (ask && !window.confirm(ask)) return;
    setBusy(u.id);
    try {
      if (what === 'sign-out') await api(`/api/operator/users/${u.id}/sign-out`, { body: {} });
      else await api(`/api/operator/users/${u.id}/suspend`, { body: { suspended: what === 'suspend' } });
      await list.load();
      onChange();
    } catch (e) {
      list.setError((e as Error).message);
    } finally {
      setBusy('');
    }
  }

  return (
    <section>
      <input className="search" placeholder="Search by name or email" value={list.q} onChange={(e) => list.setQ(e.target.value)} aria-label="Search people" />
      {list.error && <p className="error" role="alert">{list.error}</p>}
      <table className="grid">
        <thead>
          <tr><th>Name</th><th>Email</th><th>Groups</th><th>Joined</th><th>Status</th><th aria-label="Actions" /></tr>
        </thead>
        <tbody>
          {list.rows.map((u) => (
            <tr key={u.id}>
              <td>{u.displayName}</td>
              <td className="muted">{u.email}</td>
              <td>{u.groups}</td>
              <td className="muted">{fmtDate(u.createdAt)}</td>
              <td>
                {u.suspended ? <span className="pill bad">Suspended</span> : u.online ? <span className="pill ok">Online</span> : <span className="pill">Offline</span>}
                {u.isOperator && <span className="pill accent">Runs server</span>}
              </td>
              <td className="actions">
                {!u.isOperator && u.id !== me.id && (
                  <>
                    {!u.suspended && <button className="btn small" disabled={busy === u.id} onClick={() => act(u, 'sign-out')}>Sign out</button>}
                    {u.suspended ? (
                      <button className="btn small" disabled={busy === u.id} onClick={() => act(u, 'restore')}>Restore</button>
                    ) : (
                      <button className="btn small danger-text" disabled={busy === u.id} onClick={() => act(u, 'suspend')}>Suspend</button>
                    )}
                  </>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.pager}
    </section>
  );
}

function GroupsTab({ onChange }: { onChange: () => void }) {
  const list = useList<GroupRow>('/api/operator/groups', 'groups');
  async function remove(g: GroupRow) {
    if (!window.confirm(`Delete "${g.name}" for everyone? All its channels and messages are deleted. This can't be undone.`)) return;
    try {
      await api(`/api/operator/groups/${g.id}`, { method: 'DELETE' });
      await list.load();
      onChange();
    } catch (e) {
      list.setError((e as Error).message);
    }
  }
  return (
    <section>
      <input className="search" placeholder="Search groups" value={list.q} onChange={(e) => list.setQ(e.target.value)} aria-label="Search groups" />
      {list.error && <p className="error" role="alert">{list.error}</p>}
      <table className="grid">
        <thead>
          <tr><th>Group</th><th>Owner</th><th>Members</th><th>Channels</th><th>Created</th><th aria-label="Actions" /></tr>
        </thead>
        <tbody>
          {list.rows.map((g) => (
            <tr key={g.id}>
              <td>{g.name}</td>
              <td>{g.owner} <span className="muted small">{g.ownerEmail}</span></td>
              <td>{g.members}</td>
              <td>{g.channels}</td>
              <td className="muted">{fmtDate(g.createdAt)}</td>
              <td className="actions"><button className="btn small danger-text" onClick={() => remove(g)}>Delete</button></td>
            </tr>
          ))}
        </tbody>
      </table>
      {list.pager}
    </section>
  );
}

function SettingsTab({ o, onChange }: { o: Overview; onChange: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function setSignups(open: boolean) {
    setBusy(true);
    try {
      await api('/api/operator/settings', { method: 'PUT', body: { signupsOpen: open } });
      onChange();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="control-settings">
      <label className="switch-row">
        <input type="checkbox" checked={o.signupsOpen} disabled={busy} onChange={(e) => setSignups(e.target.checked)} />
        <span>
          <strong>Allow new accounts</strong>
          <span className="muted">Turn off to stop anyone new from signing up. People who already have an account can still sign in.</span>
        </span>
      </label>
      {error && <p className="error" role="alert">{error}</p>}
      <div>
        <strong>Who can open this panel</strong>
        <p className="muted">
          The accounts whose email is in <code>OPERATOR_EMAILS</code> in the server's <code>.env</code> file. Change it there, then run <code>docker compose up -d</code>.
        </p>
      </div>
      <div>
        <strong>What this panel can't see</strong>
        <p className="muted">Passwords, message text and SIP logins never appear here. SIP logins are never stored on the server at all.</p>
      </div>
    </section>
  );
}
