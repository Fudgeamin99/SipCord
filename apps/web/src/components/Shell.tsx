import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Channel, Message, PublicUser, ServerDetail, ServerMember, ServerSummary } from '@app/shared';
import { api, getToken } from '../lib/api';
import { openSocket, type AppSocket } from '../lib/socket';
import { CallController } from '../calling/controller';
import { attachProvisionReceiver } from '../calling/provision';
import { useCalls } from '../calling/useCalls';
import { ControlPanel } from './ControlPanel';
import { ServerRail } from './ServerRail';
import { ChannelSidebar, DmSidebar } from './Sidebars';
import { ChatView } from './ChatView';
import { VoiceView } from './VoiceView';
import { MemberList } from './MemberList';
import { UserPanel } from './UserPanel';
import { AddServerModal } from './AddServerModal';
import { SettingsModal } from './SettingsModal';
import { CallOverlay, DialerModal } from './CallOverlay';
import { UpdateBanner } from './UpdateBanner';
import { ContextMenu, GroupSettingsModal, NicknameModal, type MenuItem } from './Menus';
import { isMutedNow, loadChatPrefs, saveChatPrefs, type ChatPrefs } from '../lib/settings';
import { wipeAssigned } from '../lib/settings';
import { takeDueReminders, type SavedMessage } from '../lib/saved';

export type View =
  | { kind: 'server'; serverId: string; channelId: string | null }
  | { kind: 'dms'; channelId: string | null }
  | { kind: 'control'; channelId: null };

export interface AppData {
  me: PublicUser;
  online: Set<string>;
  socket: AppSocket;
  calls: CallController;
}

export function Shell({ me, isOperator, onMeChange, onSignOut }: { me: PublicUser; isOperator: boolean; onMeChange: (u: PublicUser) => void; onSignOut: () => void }) {
  const socket = useMemo(() => openSocket(getToken()!), []);
  const calls = useMemo(() => new CallController(socket, me), [socket]); // eslint-disable-line react-hooks/exhaustive-deps
  const callState = useCalls(calls);

  const [servers, setServers] = useState<ServerSummary[]>([]);
  const [details, setDetails] = useState<Record<string, ServerDetail>>({});
  const [dms, setDms] = useState<Channel[]>([]);
  const [view, setView] = useState<View>({ kind: 'dms', channelId: null });
  const [online, setOnline] = useState<Set<string>>(new Set());
  const [messages, setMessages] = useState<Record<string, Message[]>>({});
  const [typing, setTyping] = useState<Record<string, { name: string; until: number }>>({});
  const [modal, setModal] = useState<null | 'add-server' | 'settings' | 'dialer'>(null);
  const [connected, setConnected] = useState(false);
  const [menu, setMenu] = useState<{ title: string; items: (MenuItem | null)[]; x: number; y: number } | null>(null);
  const [unread, setUnread] = useState<Set<string>>(new Set());
  const [prefs, setPrefsState] = useState<ChatPrefs>(loadChatPrefs);
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;
  const [nicknameFor, setNicknameFor] = useState<string | null>(null);
  // Re-check timed mutes once a minute.
  const [, setTick] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(t);
  }, []);
  const [groupSettings, setGroupSettings] = useState<string | null>(null);
  const [features, setFeatures] = useState({ gifs: false });
  const [showMembers, setShowMembers] = useState(() => localStorage.getItem('sipcord.hideMembers') !== '1');
  /** Message to scroll to after following a message link */
  const [highlight, setHighlight] = useState<string | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;
  const meRef = useRef(me);
  meRef.current = me;

  const loadServer = useCallback(async (id: string) => {
    const r = await api<{ server: ServerDetail }>(`/api/servers/${id}`);
    setDetails((d) => ({ ...d, [id]: r.server }));
    return r.server;
  }, []);

  const openServer = useCallback(
    async (id: string) => {
      const detail = details[id] ?? (await loadServer(id));
      const first = detail.channels.find((c) => c.kind === 'text');
      setView({ kind: 'server', serverId: id, channelId: first?.id ?? null });
    },
    [details, loadServer],
  );

  // Initial load
  useEffect(() => {
    if (socket.disconnected) socket.connect(); // React dev mode mounts twice; reopen after the first cleanup
    const detachProvision = attachProvisionReceiver(socket, calls, () => calls.ice);
    const askPending = () => socket.emit('prov:pending');
    socket.on('connect', askPending);
    if (socket.connected) askPending();
    (async () => {
      const [s, d, ice, voiceCfg] = await Promise.all([
        api<{ servers: ServerSummary[] }>('/api/servers'),
        api<{ dms: Channel[] }>('/api/dms'),
        api<{ iceServers: RTCIceServer[] }>('/api/ice'),
        api<{ bridge: boolean; sip: boolean }>('/api/voice/config').catch(() => ({ bridge: false, sip: false })),
      ]);
      api<{ gifs: boolean }>('/api/features').then((f) => setFeatures({ gifs: !!f.gifs })).catch(() => {});
      calls.setVoiceBridge(voiceCfg);
      setServers(s.servers);
      setDms(d.dms);
      calls.setIceServers(ice.iceServers);
      calls.connectSip().catch(() => {});
      calls.connectAssignedSip().catch(() => {});
      if (s.servers[0]) {
        const detail = await loadServer(s.servers[0].id);
        const first = detail.channels.find((c) => c.kind === 'text');
        setView({ kind: 'server', serverId: detail.id, channelId: first?.id ?? null });
      }
    })().catch(() => {});
    return () => {
      detachProvision();
      socket.off('connect', askPending);
      calls.dispose();
      socket.close();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Opening a channel (or coming back to the window) marks it read.
  useEffect(() => {
    const clear = () => {
      const id = viewRef.current.channelId;
      if (id) setUnread((u) => (u.has(id) ? (u.delete(id), new Set(u)) : u));
    };
    clear();
    window.addEventListener('focus', clear);
    return () => window.removeEventListener('focus', clear);
  }, [view.channelId]);

  // Links: #invite/<code> joins a group, #c/<group>/<channel> opens a channel.
  useEffect(() => {
    const go = async () => {
      const h = location.hash;
      const inv = /^#invite\/([\w-]+)$/.exec(h);
      const ch = /^#c\/([\w-]+)\/([\w-]+)(?:\/([\w-]+))?$/.exec(h);
      const dm = /^#d\/([\w-]+)(?:\/([\w-]+))?$/.exec(h);
      if (!inv && !ch && !dm) return;
      history.replaceState(null, '', location.pathname + location.search);
      try {
        if (inv) {
          const info = await api<{ server: { id: string; name: string; memberCount: number } }>(`/api/invites/${inv[1]}`);
          const list = await api<{ servers: ServerSummary[] }>('/api/servers');
          if (!list.servers.some((x) => x.id === info.server.id)) {
            if (!window.confirm(`Join "${info.server.name}" (${info.server.memberCount} members)?`)) return;
            await api(`/api/invites/${inv[1]}/join`, { body: {} });
          }
          const r = await api<{ servers: ServerSummary[] }>('/api/servers');
          setServers(r.servers);
          const detail = await loadServer(info.server.id);
          setView({ kind: 'server', serverId: detail.id, channelId: detail.channels.find((c) => c.kind === 'text')?.id ?? null });
        } else if (ch) {
          const detail = await loadServer(ch[1]);
          const c = detail.channels.find((x) => x.id === ch[2]);
          setView({ kind: 'server', serverId: detail.id, channelId: c?.id ?? detail.channels.find((x) => x.kind === 'text')?.id ?? null });
          setHighlight(c && ch[3] ? ch[3] : null);
        } else if (dm) {
          setView({ kind: 'dms', channelId: dm[1] });
          setHighlight(dm[2] ?? null);
        }
      } catch (e) {
        alert((e as Error).message);
      }
    };
    void go();
    window.addEventListener('hashchange', go);
    return () => window.removeEventListener('hashchange', go);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Desktop notification for a new message while SipCord isn't focused (respects mute and the group's setting).
  const notifyMessage = (m: Message) => {
    if (document.hasFocus() || !('Notification' in window) || Notification.permission !== 'granted') return;
    const p = prefsRef.current;
    const group = Object.values(detailsRef.current).find((d) => d.channels.some((c) => c.id === m.channelId));
    if (group && (isMutedNow(p, group.id) || isMutedNow(p, m.channelId) || (p.notify[group.id] ?? 'all') === 'nothing')) return;
    if (!group && isMutedNow(p, m.channelId)) return;
    const ch = group?.channels.find((c) => c.id === m.channelId);
    const nick = group?.members.find((x) => x.id === m.author.id)?.nickname;
    const n = new Notification(group ? `${nick || m.author.displayName} (#${ch?.name}, ${group.name})` : m.author.displayName, {
      body: m.content.slice(0, 200),
      tag: m.channelId,
    });
    n.onclick = () => {
      window.focus();
      setView(group ? { kind: 'server', serverId: group.id, channelId: m.channelId } : { kind: 'dms', channelId: m.channelId });
      n.close();
    };
  };

  // Realtime events
  useEffect(() => {
    const subs: [string, (...a: any[]) => void][] = [];
    const on = (ev: string, fn: (...a: any[]) => void) => {
      (socket as any).on(ev, fn);
      subs.push([ev, fn]);
    };
    on('connect', () => setConnected(true));
    on('disconnect', (reason: string) => {
      setConnected(false);
      // The server dropped us on purpose (a group was deleted, or the account was signed out):
      // reconnect, which either refreshes our groups or signs us out if the account was stopped.
      if (reason === 'io server disconnect') {
        socket.connect();
        api<{ servers: ServerSummary[] }>('/api/servers')
          .then((r) => {
            setServers(r.servers);
            const v = viewRef.current;
            if (v.kind === 'server' && !r.servers.some((s) => s.id === v.serverId)) setView({ kind: 'dms', channelId: null });
          })
          .catch(() => {});
      }
    });
    on('connect_error', (e: Error) => {
      if (e.message === 'unauthorized') onSignOut();
    });
    on('presence:snapshot', ({ online }: { online: string[] }) => setOnline(new Set(online)));
    on('presence:update', ({ userId, status }: { userId: string; status: string }) =>
      setOnline((s) => {
        const n = new Set(s);
        status === 'online' ? n.add(userId) : n.delete(userId);
        return n;
      }),
    );
    on('message:new', (m: Message) => {
      const v = viewRef.current;
      if (m.author?.id !== meRef.current.id && !(v.kind !== 'control' && v.channelId === m.channelId && document.hasFocus())) {
        setUnread((u) => (u.has(m.channelId) ? u : new Set(u).add(m.channelId)));
        notifyMessage(m);
      }
      setMessages((all) => (all[m.channelId] ? { ...all, [m.channelId]: [...all[m.channelId], m] } : all));
      setTyping((t) => {
        if (!t[m.channelId]) return t;
        const { [m.channelId]: _, ...rest } = t;
        return rest;
      });
      // A DM from someone new: refresh the DM list
      setDms((list) => {
        if (!list.some((d) => d.id === m.channelId) && !Object.values(detailsRef.current).some((s) => s.channels.some((c) => c.id === m.channelId))) {
          api<{ dms: Channel[] }>('/api/dms').then((r) => setDms(r.dms)).catch(() => {});
        }
        return list;
      });
    });
    on('message:updated', (m: Message) =>
      setMessages((all) => {
        const list = all[m.channelId];
        if (!list) return all;
        return { ...all, [m.channelId]: list.map((x) => (x.id === m.id ? m : x.replyTo?.id === m.id ? { ...x, replyTo: { id: m.id, author: m.author, content: m.content.slice(0, 200) } } : x)) };
      }),
    );
    on('message:deleted', ({ channelId, messageId }: { channelId: string; messageId: string }) =>
      setMessages((all) => {
        const list = all[channelId];
        if (!list) return all;
        return { ...all, [channelId]: list.filter((x) => x.id !== messageId).map((x) => (x.replyTo?.id === messageId ? { ...x, replyTo: null } : x)) };
      }),
    );
    on('typing', ({ channelId, user }: { channelId: string; user: PublicUser }) => setTyping((t) => ({ ...t, [channelId]: { name: user.displayName, until: Date.now() + 4000 } })));
    on('channel:updated', (c: Channel) =>
      setDetails((d) => (c.serverId && d[c.serverId] ? { ...d, [c.serverId]: { ...d[c.serverId], channels: d[c.serverId].channels.map((x) => (x.id === c.id ? c : x)) } } : d)),
    );
    on('channel:deleted', ({ serverId, channelId }: { serverId: string; channelId: string }) => {
      setDetails((d) => (d[serverId] ? { ...d, [serverId]: { ...d[serverId], channels: d[serverId].channels.filter((x) => x.id !== channelId) } } : d));
      if (calls.getSnapshot().voice?.channelId === channelId) calls.leaveVoice();
      const v = viewRef.current;
      if (v.kind === 'server' && v.channelId === channelId) {
        const first = detailsRef.current[serverId]?.channels.find((x) => x.kind === 'text' && x.id !== channelId);
        setView({ kind: 'server', serverId, channelId: first?.id ?? null });
      }
    });
    on('channel:created', (c: Channel) =>
      setDetails((d) => (c.serverId && d[c.serverId] ? { ...d, [c.serverId]: { ...d[c.serverId], channels: [...d[c.serverId].channels, c] } } : d)),
    );
    on('member:role', ({ serverId, userId, role }: { serverId: string; userId: string; role: ServerMember['role'] }) =>
      setDetails((d) => (d[serverId] ? { ...d, [serverId]: { ...d[serverId], members: d[serverId].members.map((m) => (m.id === userId ? { ...m, role } : m)) } } : d)),
    );
    on('member:left', ({ serverId, userId }: { serverId: string; userId: string }) =>
      setDetails((d) => (d[serverId] ? { ...d, [serverId]: { ...d[serverId], members: d[serverId].members.filter((m) => m.id !== userId) } } : d)),
    );
    on('member:nickname', ({ serverId, userId, nickname }: { serverId: string; userId: string; nickname: string | null }) =>
      setDetails((d) => (d[serverId] ? { ...d, [serverId]: { ...d[serverId], members: d[serverId].members.map((m) => (m.id === userId ? { ...m, nickname } : m)) } } : d)),
    );
    on('server:updated', (s: ServerSummary) => {
      setServers((all) => all.map((x) => (x.id === s.id ? s : x)));
      setDetails((d) => (d[s.id] ? { ...d, [s.id]: { ...d[s.id], ...s } } : d));
    });
    on('member:joined', ({ serverId, user }: { serverId: string; user: ServerMember }) =>
      setDetails((d) => (d[serverId] && !d[serverId].members.some((m) => m.id === user.id) ? { ...d, [serverId]: { ...d[serverId], members: [...d[serverId].members, user] } } : d)),
    );
    if (socket.connected) setConnected(true);
    return () => {
      for (const [ev, fn] of subs) (socket as any).off(ev, fn);
    };
  }, [socket]); // eslint-disable-line react-hooks/exhaustive-deps

  const detailsRef = useRef(details);
  detailsRef.current = details;

  // Reminders set from a message's menu (kept on this device).
  useEffect(() => {
    const check = () => {
      for (const r of takeDueReminders()) {
        const text = `Reminder: ${r.author} in ${r.where}: "${r.content.slice(0, 80)}"`;
        calls.notify(text);
        if ('Notification' in window && Notification.permission === 'granted') {
          const n = new Notification('SipCord reminder', { body: `${r.author}: ${r.content.slice(0, 120)}`, tag: `rem-${r.id}` });
          n.onclick = () => {
            window.focus();
            openSaved(r);
          };
        }
      }
    };
    check();
    const t = setInterval(check, 20_000);
    return () => clearInterval(t);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const openSaved = (s: SavedMessage) => {
    location.hash = s.serverId ? `c/${s.serverId}/${s.channelId}/${s.id}` : `d/${s.channelId}/${s.id}`;
  };

  // Clear stale typing indicators
  useEffect(() => {
    const t = setInterval(() => setTyping((all) => Object.fromEntries(Object.entries(all).filter(([, v]) => v.until > Date.now()))), 1500);
    return () => clearInterval(t);
  }, []);

  const loadMessages = useCallback(async (channelId: string) => {
    const r = await api<{ messages: Message[] }>(`/api/channels/${channelId}/messages`);
    setMessages((all) => ({ ...all, [channelId]: r.messages }));
  }, []);

  const openDmWith = useCallback(async (user: PublicUser) => {
    const r = await api<{ dm: Channel }>('/api/dms', { body: { userId: user.id } });
    setDms((list) => (list.some((d) => d.id === r.dm.id) ? list : [r.dm, ...list]));
    setView({ kind: 'dms', channelId: r.dm.id });
  }, []);

  const server = view.kind === 'server' ? details[view.serverId] : undefined;
  const channel: Channel | undefined =
    view.kind === 'server' ? server?.channels.find((c) => c.id === view.channelId) : dms.find((d) => d.id === view.channelId);
  const dmPeer = channel?.kind === 'dm' ? channel.participants?.find((p) => p.id !== me.id) : undefined;
  const data: AppData = { me, online, socket, calls };

  const linkBase = `${location.origin}${location.pathname}`;
  const copy = (text: string, note: string) => {
    navigator.clipboard?.writeText(text).catch(() => {});
    calls.notify(note);
  };
  const setPrefs = (p: ChatPrefs) => {
    setPrefsState(p);
    saveChatPrefs(p);
  };
  const muteFor = (id: string, minutes: number | null) => {
    const mutedUntil = { ...prefs.mutedUntil };
    if (minutes === null) delete mutedUntil[id];
    else mutedUntil[id] = minutes < 0 ? -1 : Date.now() + minutes * 60_000;
    setPrefs({ ...prefs, mutedUntil });
  };
  const mutedHint = (id: string) => {
    const until = prefs.mutedUntil[id];
    if (until === -1) return 'Until you turn it back on';
    return `Until ${new Date(until).toLocaleString(undefined, { weekday: 'short', hour: '2-digit', minute: '2-digit' })}`;
  };
  const muteMenu = (id: string, what: string): MenuItem =>
    isMutedNow(prefs, id)
      ? { label: `Unmute ${what}`, hint: mutedHint(id), onSelect: () => muteFor(id, null) }
      : {
          label: `Mute ${what}`,
          submenu: [
            { label: 'For 15 minutes', onSelect: () => muteFor(id, 15) },
            { label: 'For 1 hour', onSelect: () => muteFor(id, 60) },
            { label: 'For 8 hours', onSelect: () => muteFor(id, 480) },
            { label: 'For 24 hours', onSelect: () => muteFor(id, 1440) },
            { label: 'Until I turn it back on', onSelect: () => muteFor(id, -1) },
          ],
        };
  const setNotify = async (groupId: string, level: 'all' | 'nothing') => {
    if (level === 'all' && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission().catch(() => {});
    setPrefs({ ...prefsRef.current, notify: { ...prefsRef.current.notify, [groupId]: level } });
  };
  const markRead = (ids: string[]) =>
    setUnread((u) => {
      const n = new Set(u);
      ids.forEach((id) => n.delete(id));
      return n;
    });

  async function leaveGroup(g: ServerSummary) {
    if (!window.confirm(`Leave "${g.name}"? You can rejoin later with an invite.`)) return;
    try {
      await api(`/api/servers/${g.id}/leave`, { body: {} });
    } catch (e) {
      return alert((e as Error).message);
    }
    if (details[g.id]?.channels.some((c) => c.id === callState.voice?.channelId)) calls.leaveVoice();
    // A SIP login an admin of this group gave you is deleted from this device too.
    wipeAssigned(g.id);
    setServers((all) => all.filter((x) => x.id !== g.id));
    setDetails((d) => {
      const { [g.id]: _gone, ...rest } = d;
      return rest;
    });
    if (viewRef.current.kind === 'server' && viewRef.current.serverId === g.id) setView({ kind: 'dms', channelId: dms[0]?.id ?? null });
  }

  async function deleteGroup(g: ServerSummary) {
    if (!window.confirm(`Delete "${g.name}" for everyone? All its channels and messages are deleted. This can't be undone.`)) return;
    // Everyone in the group, you included, is reconnected and the group disappears from their list.
    await api(`/api/servers/${g.id}`, { method: 'DELETE' }).catch((e) => alert((e as Error).message));
  }

  function openGroupMenu(serverId: string, x: number, y: number) {
    const g = servers.find((s) => s.id === serverId);
    if (!g) return;
    const owner = g.ownerId === me.id;
    const channelIds = details[serverId]?.channels.map((c) => c.id) ?? [];
    const notifyLevel = prefs.notify[g.id] ?? 'all';
    const notifyBlocked = !('Notification' in window) || Notification.permission === 'denied';
    setMenu({
      title: g.name,
      x,
      y,
      items: [
        { label: 'Mark as read', onSelect: () => markRead(channelIds) },
        null,
        { label: 'Invite people', onSelect: () => copy(`${linkBase}#invite/${g.inviteCode}`, `Invite link for ${g.name} copied. Invite code: ${g.inviteCode}`) },
        null,
        muteMenu(g.id, 'group'),
        {
          label: 'Notification settings',
          hint: notifyLevel === 'all' ? (notifyBlocked ? 'All messages (blocked by the browser)' : 'All messages') : 'Nothing',
          submenu: [
            { label: 'All messages', checked: notifyLevel === 'all', onSelect: () => void setNotify(g.id, 'all') },
            { label: 'Nothing', checked: notifyLevel === 'nothing', onSelect: () => void setNotify(g.id, 'nothing') },
          ],
        },
        {
          label: 'Hide muted channels',
          checked: prefs.hideMuted.includes(g.id),
          onSelect: () => setPrefs({ ...prefs, hideMuted: prefs.hideMuted.includes(g.id) ? prefs.hideMuted.filter((x) => x !== g.id) : [...prefs.hideMuted, g.id] }),
        },
        null,
        ...(owner ? [{ label: 'Group settings', hint: 'Name and invite code', onSelect: () => setGroupSettings(g.id) }] : []),
        { label: 'Edit group profile', hint: 'Your nickname in this group', onSelect: () => setNicknameFor(g.id) },
        null,
        owner ? { label: 'Delete group', danger: true, onSelect: () => void deleteGroup(g) } : { label: 'Leave group', danger: true, onSelect: () => void leaveGroup(g) },
      ],
    });
  }

  function openChannelMenu(c: Channel, x: number, y: number) {
    const g = c.serverId ? servers.find((s) => s.id === c.serverId) : undefined;
    if (!g) return;
    const owner = g.ownerId === me.id;
    const items: (MenuItem | null)[] = [
      ...(c.kind === 'text' ? [{ label: 'Mark as read', onSelect: () => markRead([c.id]) }, null] : []),
      { label: c.kind === 'voice' ? 'Invite to voice' : 'Invite to channel', onSelect: () => copy(`${linkBase}#invite/${g.inviteCode}`, `Invite link for ${g.name} copied.`) },
      { label: 'Copy link', onSelect: () => copy(`${linkBase}#c/${g.id}/${c.id}`, 'Channel link copied. It opens this channel for anyone in the group.') },
    ];
    if (c.kind === 'voice') {
      items.push(null, callState.voice?.channelId === c.id
        ? { label: 'Leave voice', onSelect: () => calls.leaveVoice() }
        : { label: 'Join voice', onSelect: () => { setView({ kind: 'server', serverId: g.id, channelId: c.id }); void calls.joinVoice(c.id, g.id); } });
    }
    items.push(null, muteMenu(c.id, 'channel'));
    if (owner) {
      items.push(
        null,
        {
          label: 'Rename channel',
          onSelect: () => {
            const name = window.prompt('New channel name', c.name);
            if (name?.trim() && name.trim() !== c.name) {
              api(`/api/servers/${g.id}/channels/${c.id}`, { method: 'PATCH', body: { name } }).catch((e) => alert((e as Error).message));
            }
          },
        },
        {
          label: 'Delete channel',
          danger: true,
          onSelect: () => {
            if (!window.confirm(`Delete ${c.kind === 'text' ? '#' : ''}${c.name}? Its messages are deleted. This can't be undone.`)) return;
            api(`/api/servers/${g.id}/channels/${c.id}`, { method: 'DELETE' }).catch((e) => alert((e as Error).message));
          },
        },
      );
    }
    setMenu({ title: c.kind === 'text' ? `#${c.name}` : c.name, x, y, items });
  }


  return (
    <div className="shell">
      <ServerRail
        servers={servers}
        active={view.kind === 'server' ? view.serverId : view.kind}
        isOperator={isOperator}
        onControl={() => setView({ kind: 'control', channelId: null })}
        onDms={() => setView({ kind: 'dms', channelId: dms[0]?.id ?? null })}
        onServer={openServer}
        onServerMenu={openGroupMenu}
        unread={new Set(servers.filter((g) => !isMutedNow(prefs, g.id) && details[g.id]?.channels.some((c) => unread.has(c.id) && !isMutedNow(prefs, c.id))).map((g) => g.id))}
        muted={new Set(servers.filter((g) => isMutedNow(prefs, g.id)).map((g) => g.id))}
        onAdd={() => setModal('add-server')}
      />
      {view.kind === 'control' ? (
        <main className="main">
          <UpdateBanner />
          <ControlPanel me={me} />
        </main>
      ) : (
      <>
      <aside className="sidebar">
        {view.kind === 'server' && server ? (
          <ChannelSidebar
            data={data}
            server={server}
            activeChannelId={view.channelId}
            voiceRooms={callState.voiceRooms}
            onSelect={(c) => {
              setView({ ...view, channelId: c.id });
              if (c.kind === 'voice') void calls.joinVoice(c.id, c.serverId);
            }}
            onChannelAdded={() => loadServer(server.id)}
            onMenu={(x, y) => openGroupMenu(server.id, x, y)}
            onChannelMenu={openChannelMenu}
            unread={unread}
            mutedChannels={new Set(server.channels.filter((c) => isMutedNow(prefs, c.id)).map((c) => c.id))}
            hideMuted={prefs.hideMuted.includes(server.id)}
          />
        ) : (
          <DmSidebar data={data} dms={dms} activeId={view.kind === 'dms' ? view.channelId : null} onSelect={(id) => setView({ kind: 'dms', channelId: id })} />
        )}
        <UserPanel data={data} sip={callState.sip} voice={callState.voice} selfMuted={callState.selfMuted} deafened={callState.deafened} onSettings={() => setModal('settings')} onDialer={() => setModal('dialer')} />
      </aside>
      <main className="main">
        <UpdateBanner />
        {!connected && <div className="banner warn" role="status">Reconnecting to SipCord…</div>}
        {callState.notice && (
          <div className="banner info-row" role="status">
            {callState.notice}
            <button className="link" onClick={() => calls.notify(null)}>Dismiss</button>
          </div>
        )}
        {callState.error && (
          <div className="banner error" role="alert">
            {callState.error}
            <button className="link" onClick={calls.clearError}>Dismiss</button>
          </div>
        )}
        {channel?.kind === 'voice' ? (
          <VoiceView data={data} channel={channel} voice={callState.voice} members={server?.members ?? []} rooms={callState.voiceRooms} />
        ) : channel ? (
          <ChatView
            key={channel.id}
            data={data}
            channel={channel}
            title={channel.kind === 'dm' ? dmPeer?.displayName ?? 'Direct message' : `# ${channel.name}`}
            messages={messages[channel.id]}
            nicknames={server && channel.serverId === server.id ? Object.fromEntries(server.members.filter((m) => m.nickname).map((m) => [m.id, m.nickname!])) : undefined}
            typing={typing[channel.id]?.name}
            onLoad={() => loadMessages(channel.id)}
            onCall={dmPeer ? () => calls.callUser(dmPeer, online.has(dmPeer.id), channel.id) : undefined}
            canCall={!callState.call}
            where={channel.kind === 'dm' ? `Direct message with ${dmPeer?.displayName ?? 'someone'}` : `#${channel.name} in ${server?.name ?? 'a group'}`}
            canPin={channel.kind === 'dm' || ['owner', 'admin'].includes(server?.members.find((m) => m.id === me.id)?.role ?? '')}
            canModerate={channel.kind !== 'dm' && ['owner', 'admin'].includes(server?.members.find((m) => m.id === me.id)?.role ?? '')}
            gifs={features.gifs}
            forwardTargets={[
              ...Object.values(details).flatMap((g) => g.channels.filter((c) => c.kind === 'text').map((c) => ({ id: c.id, label: c.name, group: g.name, dm: false }))),
              ...dms.map((d) => ({ id: d.id, label: d.participants?.find((p) => p.id !== me.id)?.displayName ?? 'Direct message', group: 'Direct messages', dm: true })),
            ]}
            highlight={highlight}
            onHighlighted={() => setHighlight(null)}
            onMarkUnread={() => {
              const id = channel.id;
              setUnread((u) => new Set(u).add(id));
            }}
            onOpenSaved={openSaved}
            onBellMenu={channel.kind === 'text' && channel.serverId ? (x, y) => openChannelMenu(channel, x, y) : undefined}
            membersShown={showMembers}
            onToggleMembers={channel.kind === 'text' && server ? () => {
              setShowMembers((v) => {
                localStorage.setItem('sipcord.hideMembers', v ? '1' : '0');
                return !v;
              });
            } : undefined}
          />
        ) : (
          <Empty hasServers={servers.length > 0} onAdd={() => setModal('add-server')} />
        )}
      </main>
      {server && view.kind === 'server' && channel?.kind === 'text' && showMembers && (
        <MemberList data={data} server={server} onMessage={openDmWith} voiceRooms={callState.voiceRooms} />
      )}
      </>
      )}

      {menu && <ContextMenu title={menu.title} items={menu.items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
      {nicknameFor && servers.some((x) => x.id === nicknameFor) && (
        <NicknameModal
          server={servers.find((x) => x.id === nicknameFor)!}
          current={details[nicknameFor]?.members.find((m) => m.id === me.id)?.nickname ?? ''}
          displayName={me.displayName}
          onClose={() => setNicknameFor(null)}
        />
      )}
      {groupSettings && servers.some((x) => x.id === groupSettings) && (
        <GroupSettingsModal server={servers.find((x) => x.id === groupSettings)!} onClose={() => setGroupSettings(null)} />
      )}
      {modal === 'add-server' && (
        <AddServerModal
          onClose={() => setModal(null)}
          onDone={(s) => {
            setServers((list) => (list.some((x) => x.id === s.id) ? list : [...list, s]));
            setDetails((d) => ({ ...d, [s.id]: s }));
            setView({ kind: 'server', serverId: s.id, channelId: s.channels.find((c) => c.kind === 'text')?.id ?? null });
            setModal(null);
          }}
        />
      )}
      {modal === 'settings' && (
        <SettingsModal data={data} sip={callState.sip} assignedSip={callState.assignedSip} onClose={() => setModal(null)} onMeChange={onMeChange} onSignOut={onSignOut} />
      )}
      {modal === 'dialer' && <DialerModal data={data} sip={callState.sip} onClose={() => setModal(null)} onOpenSettings={() => setModal('settings')} />}
      <CallOverlay data={data} call={callState.call} incoming={callState.incoming} />
    </div>
  );
}

function Empty({ hasServers, onAdd }: { hasServers: boolean; onAdd: () => void }) {
  return (
    <div className="empty">
      <h2>{hasServers ? 'Pick a channel or conversation' : 'Welcome to SipCord'}</h2>
      {!hasServers && (
        <>
          <p>Create a server for your friends or team, or join one with an invite link.</p>
          <button className="primary" onClick={onAdd}>Add a server</button>
        </>
      )}
    </div>
  );
}
