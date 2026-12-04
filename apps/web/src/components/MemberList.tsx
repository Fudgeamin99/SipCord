import type { PublicUser } from '@app/shared';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { Phone } from './icons';

export function MemberList(props: { data: AppData; members: PublicUser[]; onMessage: (u: PublicUser) => void; voiceRooms: Record<string, PublicUser[]> }) {
  const { me, online, calls } = props.data;
  const inVoice = new Set(Object.values(props.voiceRooms).flat().map((u) => u.id));
  const isOn = (u: PublicUser) => u.id === me.id || online.has(u.id);
  const on = props.members.filter(isOn);
  const off = props.members.filter((u) => !isOn(u));

  const row = (u: PublicUser) => (
    <li key={u.id} className={isOn(u) ? '' : 'offline'}>
      <Avatar user={u} size={32} online={isOn(u)} />
      <span className="name">
        {u.displayName}
        {inVoice.has(u.id) && <small>in voice</small>}
      </span>
      {u.id !== me.id && (
        <span className="row-actions">
          <button className="icon-btn small" onClick={() => props.onMessage(u)} aria-label={`Message ${u.displayName}`} title="Message">@</button>
          <button className="icon-btn small" onClick={() => calls.callUser(u, online.has(u.id))} aria-label={`Call ${u.displayName}`} title="Call"><Phone size={14} /></button>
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
    </aside>
  );
}
