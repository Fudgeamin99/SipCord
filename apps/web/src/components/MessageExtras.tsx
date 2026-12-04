import { useEffect, useRef, useState } from 'react';
import type { Gif } from '@app/shared';
import { api } from '../lib/api';
import { Modal } from './Modal';
import { Hash } from './icons';

export const QUICK_REACTIONS = ['😆', '❤️', '👍'];

const EMOJI: [string, string[]][] = [
  ['Smileys', ['😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣', '😊', '😇', '🙂', '😉', '😍', '🥰', '😘', '😋', '😛', '😜', '🤪', '😎', '🤓', '🥳', '🤩', '😏', '😒', '😞', '😔', '😟', '😕', '🙁', '😣', '😫', '😩', '🥺', '😢', '😭', '😤', '😠', '😡', '🤯', '😳', '🥵', '🥶', '😱', '😨', '🤔', '🤫', '🤭', '🙄', '😬', '😴', '🤤', '🤢', '🤮', '🤧', '😷', '🤒', '🤠', '😈', '💀', '👻', '👽', '🤖', '💩']],
  ['People', ['👋', '🤚', '✋', '🖖', '👌', '🤌', '✌️', '🤞', '🤟', '🤘', '🤙', '👈', '👉', '👆', '👇', '☝️', '👍', '👎', '✊', '👊', '👏', '🙌', '👐', '🤝', '🙏', '💪', '🫡', '🫶', '👀', '🧠']],
  ['Hearts', ['❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍', '🤎', '💔', '❣️', '💕', '💞', '💓', '💗', '💖', '💘', '💝']],
  ['Things', ['🔥', '✨', '⭐', '🌟', '💯', '✅', '❌', '⚠️', '❓', '❗', '💤', '🎉', '🎊', '🎁', '🏆', '🥇', '🎮', '🎧', '🎵', '📞', '💻', '📱', '☕', '🍕', '🍔', '🍟', '🍿', '🍩', '🍰', '🍺', '🥤', '🚀', '⚽', '🏀', '🐐', '🐸', '🐱', '🐶', '🦎', '🌈', '☀️', '🌙']],
];

/** Pick any emoji. Closes on Escape or a click outside. */
export function EmojiPicker(props: { x: number; y: number; onPick: (e: string) => void; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: props.x, top: props.y });
  useEffect(() => {
    const el = ref.current;
    if (el) {
      const r = el.getBoundingClientRect();
      setPos({ left: Math.max(8, Math.min(props.x - r.width, window.innerWidth - r.width - 8)), top: Math.max(8, Math.min(props.y, window.innerHeight - r.height - 8)) });
    }
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e instanceof MouseEvent && ref.current?.contains(e.target as Node)) return;
      props.onClose();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
    };
  }, [props.x, props.y]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div ref={ref} className="emoji-picker" role="dialog" aria-label="Pick an emoji" style={pos}>
      {EMOJI.map(([group, list]) => (
        <section key={group}>
          <h4>{group}</h4>
          <div className="emoji-grid">
            {list.map((e) => (
              <button key={e} className="emoji-btn" aria-label={e} onClick={() => props.onPick(e)}>{e}</button>
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}

/** Search GIFs (through the SipCord server) and pick one to send. */
export function GifPicker(props: { onPick: (g: Gif) => void; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [gifs, setGifs] = useState<Gif[] | null>(null);
  const [error, setError] = useState('');
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      try {
        const r = await api<{ gifs: Gif[] }>(`/api/gifs?q=${encodeURIComponent(q.trim())}`);
        if (live) {
          setGifs(r.gifs);
          setError('');
        }
      } catch (e) {
        if (live) setError((e as Error).message);
      }
    }, q ? 350 : 0);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [q]);

  useEffect(() => {
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent && e.key !== 'Escape') return;
      if (e instanceof MouseEvent && (ref.current?.contains(e.target as Node) || (e.target as HTMLElement).closest?.('.gif-toggle'))) return;
      props.onClose();
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div ref={ref} className="gif-picker" role="dialog" aria-label="GIFs">
      <input autoFocus placeholder="Search GIFs" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search GIFs" />
      {error && <p className="error">{error}</p>}
      {!gifs && !error && <p className="muted">Loading…</p>}
      {gifs?.length === 0 && <p className="muted">No GIFs found.</p>}
      <div className="gif-grid">
        {gifs?.map((g) => (
          <button key={g.id} className="gif-btn" title={g.title} onClick={() => props.onPick(g)}>
            <img src={g.preview} alt={g.title || 'GIF'} loading="lazy" referrerPolicy="no-referrer" />
          </button>
        ))}
      </div>
      <small className="muted gif-credit">GIFs by KLIPY</small>
    </div>
  );
}

export interface ForwardTarget {
  id: string;
  label: string;
  /** Group name, or "Direct messages" */
  group: string;
  dm: boolean;
}

/** Choose where to forward a message, with an optional note. */
export function ForwardModal(props: { preview: string; targets: ForwardTarget[]; onSend: (channelId: string, note: string) => Promise<void>; onClose: () => void }) {
  const [filter, setFilter] = useState('');
  const [pick, setPick] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const shown = props.targets.filter((t) => `${t.label} ${t.group}`.toLowerCase().includes(filter.toLowerCase()));
  return (
    <Modal title="Forward to" onClose={props.onClose}>
      <div className="forward">
        <input autoFocus placeholder="Search" value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Search conversations" />
        <div className="forward-list" role="radiogroup" aria-label="Conversations">
          {shown.map((t) => (
            <button key={t.id} role="radio" aria-checked={pick === t.id} className={`forward-row ${pick === t.id ? 'on' : ''}`} onClick={() => setPick(t.id)}>
              {t.dm ? <span className="forward-at">@</span> : <Hash size={16} />}
              <span>{t.label}</span>
              <small className="muted">{t.group}</small>
            </button>
          ))}
          {shown.length === 0 && <p className="muted">Nothing matches.</p>}
        </div>
        <blockquote className="forward-preview">{props.preview}</blockquote>
        <input placeholder="Add an optional message" value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} aria-label="Optional message" />
        {error && <p className="error" role="alert">{error}</p>}
        <div className="row-between">
          <span />
          <button
            className="primary"
            disabled={!pick || busy}
            onClick={async () => {
              setBusy(true);
              try {
                await props.onSend(pick!, note.trim());
                props.onClose();
              } catch (e) {
                setError((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            Send
          </button>
        </div>
      </div>
    </Modal>
  );
}
