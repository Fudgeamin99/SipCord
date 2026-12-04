import type { ServerSummary } from '@app/shared';
import { Logo, Plus } from './icons';

export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

export function ServerRail(props: {
  servers: ServerSummary[];
  active: string;
  onDms: () => void;
  onServer: (id: string) => void;
  onAdd: () => void;
}) {
  return (
    <nav className="rail" aria-label="Servers">
      <button className={`rail-item ${props.active === 'dms' ? 'active' : ''}`} onClick={props.onDms} aria-label="Direct messages" title="Direct messages">
        <Logo size={28} />
      </button>
      <div className="rail-sep" />
      {props.servers.map((s) => (
        <button key={s.id} className={`rail-item ${props.active === s.id ? 'active' : ''}`} onClick={() => props.onServer(s.id)} aria-label={s.name} title={s.name}>
          {initials(s.name)}
        </button>
      ))}
      <button className="rail-item add" onClick={props.onAdd} aria-label="Create or join a server" title="Add a server">
        <Plus />
      </button>
    </nav>
  );
}
