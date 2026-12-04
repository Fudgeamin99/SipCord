import { useEffect, useRef, useState } from 'react';
import type { ServerSummary } from '@app/shared';
import { api } from '../lib/api';
import { Modal } from './Modal';

export interface MenuItem {
  label: string;
  onSelect?: () => void;
  danger?: boolean;
  /** Shows a check box after the label */
  checked?: boolean;
  /** Small grey line under the label */
  hint?: string;
  /** Opens a second menu to the side */
  submenu?: (MenuItem | null)[];
  disabled?: boolean;
}

/** A right-click style menu. `null` entries draw a divider. */
export function ContextMenu(props: { title: string; items: (MenuItem | null)[]; x: number; y: number; onClose: () => void; header?: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: props.x, top: props.y });

  useEffect(() => {
    // Keep the menu on screen.
    const el = ref.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ left: Math.max(8, Math.min(props.x, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(props.y, window.innerHeight - r.height - 8)) });
      el.querySelector<HTMLButtonElement>('.menu-item')?.focus();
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

  return (
    <div ref={ref} className="context-menu" role="menu" aria-label={`${props.title} options`} style={pos} onContextMenu={(e) => e.preventDefault()}>
      {props.header ?? <div className="menu-title">{props.title}</div>}
      <MenuItems items={props.items} onClose={props.onClose} />
    </div>
  );
}

function MenuItems({ items, onClose }: { items: (MenuItem | null)[]; onClose: () => void }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <>
      {items.map((it, i) =>
        it === null ? (
          <div key={i} className="menu-sep" />
        ) : (
          <div key={i} className="menu-row" onMouseEnter={() => setOpen(it.submenu ? i : null)}>
            <button
              role={it.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
              aria-checked={it.checked}
              aria-haspopup={it.submenu ? 'menu' : undefined}
              aria-expanded={it.submenu ? open === i : undefined}
              disabled={it.disabled}
              className={`menu-item ${it.danger ? 'danger' : ''}`}
              onClick={() => {
                if (it.submenu) return setOpen(open === i ? null : i);
                onClose();
                it.onSelect?.();
              }}
              onKeyDown={(e) => {
                if (it.submenu && e.key === 'ArrowRight') setOpen(i);
              }}
            >
              <span className="menu-label">
                {it.label}
                {it.hint && <small>{it.hint}</small>}
              </span>
              {it.checked !== undefined && <span className={`menu-check ${it.checked ? 'on' : ''}`} aria-hidden="true">{it.checked ? '✓' : ''}</span>}
              {it.submenu && <span className="menu-arrow" aria-hidden="true">›</span>}
            </button>
            {it.submenu && open === i && (
              <div className="context-menu submenu" role="menu" aria-label={it.label}>
                <MenuItems items={it.submenu} onClose={onClose} />
              </div>
            )}
          </div>
        ),
      )}
    </>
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

/** Set the name you're shown with in one group. */
export function NicknameModal(props: { server: ServerSummary; current: string; displayName: string; onClose: () => void }) {
  const [nick, setNick] = useState(props.current);
  const [error, setError] = useState<string | null>(null);
  async function save(e: React.FormEvent) {
    e.preventDefault();
    try {
      await api(`/api/servers/${props.server.id}/me`, { method: 'PATCH', body: { nickname: nick } });
      props.onClose();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <Modal title={`Your profile in ${props.server.name}`} onClose={props.onClose}>
      <form className="group-settings" onSubmit={save}>
        <label>
          Nickname
          <input value={nick} onChange={(e) => setNick(e.target.value)} maxLength={32} placeholder={props.displayName} autoFocus />
        </label>
        <p className="muted">Only shown in this group. Leave it empty to use your name, {props.displayName}.</p>
        <div className="row-between">
          <span />
          <button className="primary">Save</button>
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
    </Modal>
  );
}
