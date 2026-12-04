import { useEffect, useRef, useState } from 'react';
import type { ServerSummary } from '@app/shared';
import { api } from '../lib/api';
import { Modal } from './Modal';

export type GroupMenuAction = 'invite' | 'settings' | 'leave' | 'delete';

/** Right-click menu for a group (also opened from the group name at the top of the channel list). */
export function GroupMenu(props: {
  server: ServerSummary;
  isOwner: boolean;
  x: number;
  y: number;
  onAction: (a: GroupMenuAction) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: props.x, top: props.y });

  useEffect(() => {
    // Keep the menu on screen.
    const el = ref.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ left: Math.min(props.x, window.innerWidth - r.width - 8), top: Math.min(props.y, window.innerHeight - r.height - 8) });
    }
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      props.onClose();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    window.addEventListener('resize', close);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
      window.removeEventListener('resize', close);
      window.removeEventListener('blur', close);
    };
  }, [props.x, props.y]); // eslint-disable-line react-hooks/exhaustive-deps

  const item = (a: GroupMenuAction, label: string, danger = false) => (
    <button role="menuitem" className={`menu-item ${danger ? 'danger' : ''}`} onClick={() => { props.onClose(); props.onAction(a); }}>
      {label}
    </button>
  );

  return (
    <div ref={ref} className="context-menu" role="menu" aria-label={`${props.server.name} options`} style={pos} onContextMenu={(e) => e.preventDefault()}>
      <div className="menu-title">{props.server.name}</div>
      {item('invite', 'Invite people')}
      {props.isOwner && item('settings', 'Group settings')}
      <div className="menu-sep" />
      {props.isOwner ? item('delete', 'Delete group', true) : item('leave', 'Leave group', true)}
    </div>
  );
}

/** Owner-only: rename the group and replace its invite code. */
export function GroupSettingsModal(props: { server: ServerSummary; onClose: () => void }) {
  const [name, setName] = useState(props.server.name);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/servers/${props.server.id}`, { method: 'PATCH', body: { name } });
      props.onClose();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function resetInvite() {
    if (!window.confirm('Make a new invite code? The old code and links stop working.')) return;
    setError(null);
    try {
      const r = await api<{ server: ServerSummary }>(`/api/servers/${props.server.id}/invite`, { body: {} });
      setNote(`New invite code: ${r.server.inviteCode}`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal title="Group settings" onClose={props.onClose}>
      <form className="group-settings" onSubmit={save}>
        <label>Group name<input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} required autoFocus /></label>
        <div className="row-between">
          <button type="button" className="btn" onClick={resetInvite}>Reset invite code</button>
          <button className="primary" disabled={busy || !name.trim() || name.trim() === props.server.name}>Save</button>
        </div>
        {note && <p className="muted">{note}</p>}
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}
