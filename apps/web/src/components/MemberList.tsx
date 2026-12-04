import { useState } from 'react';
import type { PublicUser, ServerDetail, ServerMember } from '@app/shared';
import { api } from '../lib/api';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { Phone } from './icons';
import { MemberAdminModal } from './MemberAdminModal';

const ROLE_LABEL: Record<ServerMember['role'], string> = { owner: 'Owner', admin: 'Admin', member: '' };

export function MemberList(props: { data: AppData; server: ServerDetail; onMessage: (u: PublicUser) => void; voiceRooms: Record<string, PublicUser[]> }) {
  const { me, online, calls } = props.data;
  const [managing, setManaging] = useState<ServerMember | null>(null);
  const myRole = props.server.members.find((m) => m.id === me.id)?.role ?? 'member';
  const amAdmin = myRole === 'owner' || myRole === 'admin';
  const inVoice = new Set(Object.values(props.voiceRooms).flat().map((u) => u.id));
  const isOn = (u: PublicUser) => u.id === me.id || online.has(u.id);
  const members = props.server.members;
  const on = members.filter(isOn);
  const off = members.filter((u) => !isOn(u));

  const row = (u: ServerMember) => (
    <li key={u.id} className={isOn(u) ? '' : 'offline'}>
      <Avatar user={u} size={32} online={isOn(u)} />
      <span className="name">
        <span title={u.nickname ? u.displayName : undefined}>{u.nickname || u.displayName} {ROLE_LABEL[u.role] && <span className={`role ${u.role}`}>{ROLE_LABEL[u.role]}</span>}</span>
        {inVoice.has(u.id) && <small>in voice</small>}
      </span>
      {u.id !== me.id && (
        <span className="row-actions">
          <button className="icon-btn small" onClick={() => props.onMessage(u)} aria-label={`Message ${u.displayName}`} title="Message">@</button>
          <button className="icon-btn small" onClick={() => calls.callUser(u, online.has(u.id))} aria-label={`Call ${u.displayName}`} title="Call"><Phone size={14} /></button>
          {amAdmin && (
            <button className="icon-btn small" onClick={() => setManaging(u)} aria-label={`Manage ${u.displayName}`} title="Manage">⋯</button>
          )}
        </span>
      )}
    </li>
  );

  return (
    <aside className="members" aria-label="Members">
      <div className="section-title">Online — {on.length}</div>
      <ul>{on.map(row)}</ul>
      {off.length > 0 && <div className="section-title">Offline — {off.length}</div>}
      <ul>{off.map(row)}</ul>
      {managing && (
        <MemberAdminModal
          data={props.data}
          server={props.server}
          member={props.server.members.find((m) => m.id === managing.id) ?? managing}
          myRole={myRole}
          online={online.has(managing.id)}
          onClose={() => setManaging(null)}
          onRole={async (role) => {
            await api(`/api/servers/${props.server.id}/members/${managing.id}`, { method: 'PATCH', body: { role } });
          }}
        />
      )}
    </aside>
  );
}
