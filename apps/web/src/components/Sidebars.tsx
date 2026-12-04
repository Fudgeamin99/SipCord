import { useState } from 'react';
import type { Channel, PublicUser, ServerDetail } from '@app/shared';
import { api } from '../lib/api';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { Chevron, Hash, Plus, Speaker } from './icons';

export function ChannelSidebar(props: {
  data: AppData;
  server: ServerDetail;
  activeChannelId: string | null;
  voiceRooms: Record<string, PublicUser[]>;
  onSelect: (c: Channel) => void;
  onChannelAdded: () => void;
  onMenu: (x: number, y: number) => void;
  onChannelMenu: (c: Channel, x: number, y: number) => void;
  unread: Set<string>;
  mutedChannels: Set<string>;
  hideMuted: boolean;
}) {
  const { server, data } = props;
  const isOwner = server.ownerId === data.me.id;
  const [copied, setCopied] = useState(false);
  const shown = (c: Channel) => !props.hideMuted || !props.mutedChannels.has(c.id) || c.id === props.activeChannelId;
  const text = server.channels.filter((c) => c.kind === 'text' && shown(c));
  const voice = server.channels.filter((c) => c.kind === 'voice' && shown(c));

  async function addChannel(kind: 'text' | 'voice') {
    const name = window.prompt(kind === 'text' ? 'New text channel name' : 'New voice channel name');
    if (!name?.trim()) return;
    await api(`/api/servers/${server.id}/channels`, { body: { name, kind } }).catch((e) => alert(e.message));
    props.onChannelAdded();
  }

  const chanClass = (c: Channel) =>
    `chan ${props.activeChannelId === c.id ? 'active' : ''} ${props.mutedChannels.has(c.id) ? 'muted-chan' : props.unread.has(c.id) ? 'unread' : ''}`;
  const menuFor = (c: Channel) => (e: React.MouseEvent) => {
    e.preventDefault();
    props.onChannelMenu(c, e.clientX, e.clientY);
  };

  const inviteLink = `${location.origin}${location.pathname}#invite/${server.inviteCode}`;

  return (
    <div className="sidebar-body">
      <header className="sidebar-head">
        <button
          className="group-name"
          aria-haspopup="menu"
          title="Group options"
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            props.onMenu(r.left + 8, r.bottom + 4);
          }}
        >
          <h2>{server.name}</h2>
          <Chevron size={16} />
        </button>
      </header>
      <div className="sidebar-scroll">
        <button
          className="invite"
          onClick={() => {
            navigator.clipboard?.writeText(server.inviteCode).catch(() => {});
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          }}
          title={inviteLink}
        >
          {copied ? 'Invite code copied' : `Invite code: ${server.inviteCode}`}
        </button>
        <Section title="Text channels" onAdd={isOwner ? () => addChannel('text') : undefined}>
          {text.map((c) => (
            <button key={c.id} className={chanClass(c)} onClick={() => props.onSelect(c)} onContextMenu={menuFor(c)}>
              <Hash size={16} /> {c.name}
            </button>
          ))}
        </Section>
        <Section title="Voice channels" onAdd={isOwner ? () => addChannel('voice') : undefined}>
          {voice.map((c) => (
            <div key={c.id}>
              <button className={chanClass(c)} onClick={() => props.onSelect(c)} onContextMenu={menuFor(c)}>
                <Speaker size={16} /> {c.name}
              </button>
              <ul className="voice-users">
                {(props.voiceRooms[c.id] ?? []).map((u) => (
                  <li key={u.id}><Avatar user={u} size={20} /> {u.displayName}</li>
                ))}
              </ul>
            </div>
          ))}
        </Section>
      </div>
    </div>
  );
}

function Section({ title, onAdd, children }: { title: string; onAdd?: () => void; children: React.ReactNode }) {
  return (
    <section className="chan-section">
      <div className="section-title">
        <span>{title}</span>
        {onAdd && <button className="icon-btn small" onClick={onAdd} aria-label={`Add ${title.toLowerCase().replace(/s$/, '')}`}><Plus size={14} /></button>}
      </div>
      {children}
    </section>
  );
}

export function DmSidebar(props: { data: AppData; dms: Channel[]; activeId: string | null; onSelect: (id: string) => void }) {
  const { me, online } = props.data;
  return (
    <div className="sidebar-body">
      <header className="sidebar-head"><h2>Direct messages</h2></header>
      <div className="sidebar-scroll">
        {props.dms.length === 0 && <p className="muted pad">No conversations yet. Open someone from a server's member list to message or call them.</p>}
        {props.dms.map((d) => {
          const other = d.participants?.find((p) => p.id !== me.id);
          if (!other) return null;
          return (
            <button key={d.id} className={`dm ${props.activeId === d.id ? 'active' : ''}`} onClick={() => props.onSelect(d.id)}>
              <Avatar user={other} size={32} online={online.has(other.id)} /> {other.displayName}
            </button>
          );
        })}
      </div>
    </div>
  );
}
