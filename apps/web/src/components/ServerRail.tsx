import type { ServerSummary } from '@app/shared';
import { Logo, Plus, Shield } from './icons';

export const initials = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0]!.toUpperCase()).join('') || '?';

export function ServerRail(props: {
  servers: ServerSummary[];
  active: string;
  onDms: () => void;
  onServer: (id: string) => void;
  onServerMenu: (id: string, x: number, y: number) => void;
  unread: Set<string>;
  muted: Set<string>;
  onAdd: () => void;
  isOperator?: boolean;
  onControl?: () => void;
}) {
  return (
    <nav className="rail" aria-label="Servers">
      <button className={`rail-item ${props.active === 'dms' ? 'active' : ''}`} onClick={props.onDms} aria-label="Direct messages" title="Direct messages">
        <Logo size={28} />
      </button>
      <div className="rail-sep" />
      {props.servers.map((s) => (
        <button key={s.id} className={`rail-item ${props.active === s.id ? 'active' : ''} ${props.unread.has(s.id) ? 'has-unread' : ''} ${props.muted.has(s.id) ? 'muted-group' : ''}`} onClick={() => props.onServer(s.id)} aria-label={s.name} title={s.name}
          onContextMenu={(e) => { e.preventDefault(); props.onServerMenu(s.id, e.clientX, e.clientY); }}>
          {initials(s.name)}
        </button>
      ))}
      <button className="rail-item add" onClick={props.onAdd} aria-label="Create or join a server" title="Add a server">
        <Plus />
      </button>
      {props.isOperator && (
        <button className={`rail-item rail-control ${props.active === 'control' ? 'active' : ''}`} onClick={props.onControl}
          aria-label="Server control panel" title="Server control panel">
          <Shield size={22} />
        </button>
      )}
    </nav>
  );
}
