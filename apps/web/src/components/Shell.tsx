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
import { GroupMenu, GroupSettingsModal, type GroupMenuAction } from './GroupMenu';
import { wipeAssigned } from '../lib/settings';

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
  const [groupMenu, setGroupMenu] = useState<{ serverId: string; x: number; y: number } | null>(null);
  const [groupSettings, setGroupSettings] = useState<string | null>(null);
  const viewRef = useRef(view);
  viewRef.current = view;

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
    on('typing', ({ channelId, user }: { channelId: string; user: PublicUser }) => setTyping((t) => ({ ...t, [channelId]: { name: user.displayName, until: Date.now() + 4000 } })));
    on('channel:created', (c: Channel) =>
      setDetails((d) => (c.serverId && d[c.serverId] ? { ...d, [c.serverId]: { ...d[c.serverId], channels: [...d[c.serverId].channels, c] } } : d)),
    );
    on('member:role', ({ serverId, userId, role }: { serverId: string; userId: string; role: ServerMember['role'] }) =>
      setDetails((d) => (d[serverId] ? { ...d, [serverId]: { ...d[serverId], members: d[serverId].members.map((m) => (m.id === userId ? { ...m, role } : m)) } } : d)),
    );
    on('member:left', ({ serverId, userId }: { serverId: string; userId: string }) =>
      setDetails((d) => (d[serverId] ? { ...d, [serverId]: { ...d[serverId], members: d[serverId].members.filter((m) => m.id !== userId) } } : d)),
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

  async function groupAction(serverId: string, action: GroupMenuAction) {
    const g = servers.find((x) => x.id === serverId);
    if (!g) return;
    if (action === 'invite') {
      const link = `${location.origin}${location.pathname}#invite/${g.inviteCode}`;
      await navigator.clipboard?.writeText(link).catch(() => {});
      calls.notify(`Invite link for ${g.name} copied. Invite code: ${g.inviteCode}`);
    } else if (action === 'settings') {
      setGroupSettings(serverId);
    } else if (action === 'leave') {
      if (!window.confirm(`Leave "${g.name}"? You can rejoin later with an invite.`)) return;
      try {
        await api(`/api/servers/${serverId}/leave`, { body: {} });
      } catch (e) {
        return alert((e as Error).message);
      }
      const inGroupVoice = details[serverId]?.channels.some((c) => c.id === callState.voice?.channelId);
      if (inGroupVoice) calls.leaveVoice();
      // A SIP login an admin of this group gave you is deleted from this device too.
      wipeAssigned(serverId);
      setServers((all) => all.filter((x) => x.id !== serverId));
      setDetails((d) => {
        const { [serverId]: _gone, ...rest } = d;
        return rest;
      });
      if (viewRef.current.kind === 'server' && viewRef.current.serverId === serverId) setView({ kind: 'dms', channelId: dms[0]?.id ?? null });
    } else if (action === 'delete') {
      if (!window.confirm(`Delete "${g.name}" for everyone? All its channels and messages are deleted. This can't be undone.`)) return;
      // Everyone in the group, you included, is reconnected and the group disappears from their list.
      await api(`/api/servers/${serverId}`, { method: 'DELETE' }).catch((e) => alert((e as Error).message));
    }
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
        onServerMenu={(serverId, x, y) => setGroupMenu({ serverId, x, y })}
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
            onMenu={(x, y) => setGroupMenu({ serverId: server.id, x, y })}
          />
        ) : (
          <DmSidebar data={data} dms={dms} activeId={view.kind === 'dms' ? view.channelId : null} onSelect={(id) => setView({ kind: 'dms', channelId: id })} />
        )}
        <UserPanel data={data} sip={callState.sip} voice={callState.voice} onSettings={() => setModal('settings')} onDialer={() => setModal('dialer')} />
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
            typing={typing[channel.id]?.name}
            onLoad={() => loadMessages(channel.id)}
            onCall={dmPeer ? () => calls.callUser(dmPeer, online.has(dmPeer.id), channel.id) : undefined}
            canCall={!callState.call}
          />
        ) : (
          <Empty hasServers={servers.length > 0} onAdd={() => setModal('add-server')} />
        )}
      </main>
      {server && view.kind === 'server' && channel?.kind === 'text' && (
        <MemberList data={data} server={server} onMessage={openDmWith} voiceRooms={callState.voiceRooms} />
      )}
      </>
      )}

      {groupMenu && servers.some((x) => x.id === groupMenu.serverId) && (
        <GroupMenu
          server={servers.find((x) => x.id === groupMenu.serverId)!}
          isOwner={servers.find((x) => x.id === groupMenu.serverId)!.ownerId === me.id}
          x={groupMenu.x}
          y={groupMenu.y}
          onClose={() => setGroupMenu(null)}
          onAction={(a) => void groupAction(groupMenu.serverId, a)}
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
