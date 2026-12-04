import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { isGifUrl, type Channel, type Message } from '@app/shared';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { Bell, Bookmark, Close, Forward, More, Phone, Pin, Reply, Smile, Users, Wave } from './icons';
import { ContextMenu, type MenuItem } from './Menus';
import { EmojiPicker, ForwardModal, GifPicker, QUICK_REACTIONS, type ForwardTarget } from './MessageExtras';
import { api } from '../lib/api';
import { addReminder, isBookmarked, loadBookmarks, removeBookmark, toSaved, toggleBookmark, tomorrowMorning, type SavedMessage } from '../lib/saved';

const MENU_REACTIONS = ['😆', '❤️', '👍', '🤓'];

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
const when = (iso: string) => new Date(iso).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' });

export function ChatView(props: {
  data: AppData;
  channel: Channel;
  title: string;
  messages?: Message[];
  /** Group nicknames by user id */
  nicknames?: Record<string, string>;
  typing?: string;
  onLoad: () => void;
  onCall?: () => void;
  canCall: boolean;
  /** "#general in My Group" or "Direct message with Sam", for bookmarks and reminders */
  where: string;
  /** May pin messages and delete other people's (group owner/admin; anyone in a DM can pin) */
  canPin: boolean;
  canModerate: boolean;
  gifs: boolean;
  forwardTargets: ForwardTarget[];
  /** Message to scroll to and flash (from a message link) */
  highlight?: string | null;
  onHighlighted?: () => void;
  onMarkUnread: () => void;
  onOpenSaved: (s: SavedMessage) => void;
  onBellMenu?: (x: number, y: number) => void;
  membersShown?: boolean;
  onToggleMembers?: () => void;
}) {
  const { socket, me } = props.data;
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [replyTo, setReplyTo] = useState<Message | null>(null);
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [menu, setMenu] = useState<{ m: Message; x: number; y: number } | null>(null);
  const [picker, setPicker] = useState<{ m: Message | null; x: number; y: number } | null>(null);
  const [gifOpen, setGifOpen] = useState(false);
  const [forward, setForward] = useState<Message | null>(null);
  const [panel, setPanel] = useState<null | 'pins' | 'saved'>(null);
  const [pins, setPins] = useState<Message[] | null>(null);
  const [flash, setFlash] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const lastTyping = useRef(0);
  const [, bump] = useState(0);

  useEffect(() => {
    if (!props.messages) props.onLoad();
  }, [props.channel.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [props.messages?.length]);

  useEffect(() => {
    const on = () => bump((n) => n + 1);
    window.addEventListener('sipcord-saved', on);
    return () => window.removeEventListener('sipcord-saved', on);
  }, []);

  // Jump to a linked message once it's loaded.
  useEffect(() => {
    if (props.highlight && props.messages?.some((m) => m.id === props.highlight)) {
      jumpTo(props.highlight);
      props.onHighlighted?.();
    }
  }, [props.highlight, props.messages]); // eslint-disable-line react-hooks/exhaustive-deps

  const nameOf = (u: { id: string; displayName: string }) => props.nicknames?.[u.id] ?? u.displayName;
  const ack = (r: { ok: boolean; error?: string }) => (r.ok ? setError('') : setError(r.error ?? 'Something went wrong.'));

  function jumpTo(id: string) {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(id)}"]`);
    if (!el) return setError('That message is further back than what is loaded.');
    el.scrollIntoView({ block: 'center', behavior: 'smooth' });
    setFlash(id);
    setTimeout(() => setFlash((f) => (f === id ? null : f)), 2000);
  }

  async function sendText(content: string, extra: { replyToId?: string } = {}) {
    return socket.emitWithAck('message:send', { channelId: props.channel.id, content, ...extra });
  }

  async function send(e: FormEvent) {
    e.preventDefault();
    const content = draft.trim();
    if (!content) return;
    setDraft('');
    const r = await sendText(content, replyTo ? { replyToId: replyTo.id } : {});
    if (!r.ok) {
      setError(r.error ?? 'Could not send.');
      setDraft(content);
    } else {
      setError('');
      setReplyTo(null);
    }
  }

  const react = (m: Message, emoji: string) => {
    const mine = m.reactions?.find((r) => r.emoji === emoji)?.userIds.includes(me.id) ?? false;
    socket.emitWithAck('message:react', { messageId: m.id, emoji, on: !mine }).then(ack);
  };

  const startReply = (m: Message) => {
    setEditing(null);
    setReplyTo(m);
    inputRef.current?.focus();
  };

  async function saveEdit() {
    if (!editing) return;
    const text = editing.text.trim();
    const orig = props.messages?.find((m) => m.id === editing.id);
    if (!text) return remove(orig!);
    if (text !== orig?.content) ack(await socket.emitWithAck('message:edit', { messageId: editing.id, content: text }));
    setEditing(null);
  }

  async function remove(m: Message) {
    if (!window.confirm('Delete this message? This can\'t be undone.')) return;
    ack(await socket.emitWithAck('message:delete', { messageId: m.id }));
    setEditing(null);
  }

  const link = (m: Message) =>
    `${location.origin}${location.pathname}#${props.channel.serverId ? `c/${props.channel.serverId}/${props.channel.id}` : `d/${props.channel.id}`}/${m.id}`;

  const copy = (text: string) => navigator.clipboard?.writeText(text).catch(() => window.prompt('Copy this:', text));

  const saved = (m: Message) => toSaved(m, props.channel.serverId, props.where, nameOf(m.author));

  const remind = (m: Message, ms: number | 'tomorrow') => {
    const at = ms === 'tomorrow' ? tomorrowMorning() : Date.now() + ms;
    addReminder({ ...saved(m), at });
    if ('Notification' in window && Notification.permission === 'default') void Notification.requestPermission();
    setError('');
  };

  function speak(m: Message) {
    if (!('speechSynthesis' in window)) return setError('This device can\'t read messages aloud.');
    speechSynthesis.cancel();
    const text = isGifUrl(m.content) ? 'a GIF' : m.content;
    speechSynthesis.speak(new SpeechSynthesisUtterance(`${nameOf(m.author)} said ${text}`));
  }

  function menuItems(m: Message): (MenuItem | null)[] {
    const mine = m.author.id === me.id;
    const text = m.kind === 'text';
    const items: (MenuItem | null)[] = [
      { label: 'Add Reaction', onSelect: () => setPicker({ m, x: menuPos.current.x + 220, y: menuPos.current.y }) },
    ];
    if (mine && text) items.push({ label: 'Edit Message', onSelect: () => setEditing({ id: m.id, text: m.content }) });
    items.push(
      { label: 'Reply', onSelect: () => startReply(m) },
      { label: 'Forward', onSelect: () => setForward(m) },
      null,
      { label: 'Copy Text', onSelect: () => copy(m.content) },
    );
    if (props.canPin) items.push({ label: m.pinned ? 'Unpin Message' : 'Pin Message', onSelect: () => socket.emitWithAck('message:pin', { messageId: m.id, pinned: !m.pinned }).then(ack) });
    items.push(
      { label: isBookmarked(m.id) ? 'Remove Bookmark' : 'Bookmark Message', onSelect: () => toggleBookmark(saved(m)) },
      {
        label: 'Create Reminder',
        submenu: [
          { label: 'In 15 minutes', onSelect: () => remind(m, 15 * 60_000) },
          { label: 'In 1 hour', onSelect: () => remind(m, 60 * 60_000) },
          { label: 'In 3 hours', onSelect: () => remind(m, 3 * 60 * 60_000) },
          { label: 'Tomorrow at 9 AM', onSelect: () => remind(m, 'tomorrow') },
        ],
      },
      { label: 'Mark Unread', onSelect: props.onMarkUnread },
      { label: 'Copy Message Link', onSelect: () => copy(link(m)) },
      { label: 'Speak Message', onSelect: () => speak(m) },
    );
    if (mine || props.canModerate) items.push(null, { label: 'Delete Message', danger: true, onSelect: () => void remove(m) });
    return items;
  }
  const menuPos = useRef({ x: 0, y: 0 });
  const openMenu = (m: Message, x: number, y: number) => {
    menuPos.current = { x, y };
    setMenu({ m, x, y });
  };

  async function openPins() {
    if (panel === 'pins') return setPanel(null);
    setPanel('pins');
    setPins(null);
    try {
      setPins((await api<{ messages: Message[] }>(`/api/channels/${props.channel.id}/pins`)).messages);
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const placeholder = props.channel.kind === 'dm' ? `Message ${props.title}` : `Message #${props.channel.name}`;
  const lastMine = [...(props.messages ?? [])].reverse().find((m) => m.author.id === me.id && m.kind === 'text');
  const bookmarks = panel === 'saved' ? loadBookmarks() : [];

  const body = (m: Message) =>
    isGifUrl(m.content) ? (
      <img className="msg-gif" src={m.content} alt="GIF" loading="lazy" referrerPolicy="no-referrer" />
    ) : (
      <p>
        {m.content}
        {m.editedAt && <small className="edited" title={when(m.editedAt)}> (edited)</small>}
      </p>
    );

  return (
    <section className="chat">
      <header className="main-head">
        <h1>{props.title}</h1>
        {props.onCall && (
          <button className="btn" onClick={props.onCall} disabled={!props.canCall}>
            <Phone size={16} /> Call
          </button>
        )}
        {props.onBellMenu && (
          <button className="icon-btn" aria-label="Notification settings" title="Notification settings" onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); props.onBellMenu!(r.left, r.bottom + 6); }}>
            <Bell />
          </button>
        )}
        <button className={`icon-btn ${panel === 'pins' ? 'on' : ''}`} aria-label="Pinned messages" title="Pinned messages" aria-pressed={panel === 'pins'} onClick={openPins}>
          <Pin />
        </button>
        <button className={`icon-btn ${panel === 'saved' ? 'on' : ''}`} aria-label="Bookmarks" title="Bookmarks" aria-pressed={panel === 'saved'} onClick={() => setPanel(panel === 'saved' ? null : 'saved')}>
          <Bookmark />
        </button>
        {props.onToggleMembers && (
          <button className={`icon-btn ${props.membersShown ? 'on' : ''}`} aria-label={props.membersShown ? 'Hide member list' : 'Show member list'} title="Member list" aria-pressed={props.membersShown} onClick={props.onToggleMembers}>
            <Users />
          </button>
        )}
      </header>

      {panel && (
        <div className="side-panel" role="region" aria-label={panel === 'pins' ? 'Pinned messages' : 'Bookmarks'}>
          <div className="row-between">
            <h3>{panel === 'pins' ? 'Pinned messages' : 'Bookmarks'}</h3>
            <button className="icon-btn" aria-label="Close" onClick={() => setPanel(null)}><Close size={16} /></button>
          </div>
          {panel === 'pins' && !pins && <p className="muted">Loading…</p>}
          {panel === 'pins' && pins?.length === 0 && <p className="muted">No pinned messages here yet.</p>}
          {panel === 'pins' && pins?.map((m) => (
            <button key={m.id} className="saved-row" onClick={() => jumpTo(m.id)}>
              <strong>{nameOf(m.author)}</strong> <small className="muted">{when(m.createdAt)}</small>
              <span>{isGifUrl(m.content) ? 'GIF' : m.content}</span>
            </button>
          ))}
          {panel === 'saved' && bookmarks.length === 0 && <p className="muted">Bookmark a message from its menu to find it here. Bookmarks stay on this device.</p>}
          {panel === 'saved' && bookmarks.map((b) => (
            <div key={b.id} className="saved-row">
              <button className="link-block" onClick={() => props.onOpenSaved(b)}>
                <strong>{b.author}</strong> <small className="muted">{b.where} · {when(b.createdAt)}</small>
                <span>{isGifUrl(b.content) ? 'GIF' : b.content}</span>
              </button>
              <button className="icon-btn" aria-label="Remove bookmark" onClick={() => removeBookmark(b.id)}><Close size={14} /></button>
            </div>
          ))}
        </div>
      )}

      <div className="messages" ref={listRef} aria-live="polite">
        {!props.messages && <p className="muted pad">Loading…</p>}
        {props.messages?.length === 0 && <p className="muted pad">No messages yet. Say hello.</p>}
        {props.messages?.map((m, i) => {
          const prev = props.messages![i - 1];
          const grouped = prev && prev.author.id === m.author.id && m.kind === 'text' && prev.kind === 'text' && !m.replyTo && !m.forwarded &&
            +new Date(m.createdAt) - +new Date(prev.createdAt) < 5 * 60_000;
          if (m.kind === 'call') {
            return <div key={m.id} data-id={m.id} className="call-log"><Phone size={14} /> {m.content} · {time(m.createdAt)}</div>;
          }
          const isJoin = m.kind === 'join';
          return (
            <article
              key={m.id}
              data-id={m.id}
              className={`msg ${grouped ? 'grouped' : ''} ${isJoin ? 'join' : ''} ${flash === m.id ? 'flash' : ''} ${m.pinned ? 'pinned' : ''} ${menu?.m.id === m.id || picker?.m?.id === m.id ? 'active' : ''}`}
              onContextMenu={(e) => {
                e.preventDefault();
                openMenu(m, e.clientX, e.clientY);
              }}
            >
              {m.replyTo !== undefined && m.replyTo !== null && (
                <button className="reply-ref" onClick={() => jumpTo(m.replyTo!.id)}>
                  <span className="reply-line" aria-hidden="true" />
                  <strong>{nameOf(m.replyTo.author)}</strong> {isGifUrl(m.replyTo.content) ? 'GIF' : m.replyTo.content}
                </button>
              )}
              <div className="msg-row">
                {isJoin ? (
                  <span className="join-arrow" aria-hidden="true">→</span>
                ) : !grouped ? (
                  <Avatar user={m.author} />
                ) : (
                  <time className="side-time">{time(m.createdAt)}</time>
                )}
                <div className="msg-body">
                  {isJoin ? (
                    <div className="join-line">
                      <span><strong>{nameOf(m.author)}</strong> just showed up! <time>{time(m.createdAt)}</time></span>
                      {m.author.id !== me.id && (
                        <button className="btn wave" onClick={() => sendText('👋', { replyToId: m.id }).then(ack)}>
                          <Wave size={16} /> Wave to say hi!
                        </button>
                      )}
                    </div>
                  ) : (
                    <>
                      {!grouped && (
                        <div className="msg-head">
                          <strong title={props.nicknames?.[m.author.id] ? m.author.displayName : undefined}>{nameOf(m.author)}</strong> <time title={when(m.createdAt)}>{time(m.createdAt)}</time>
                          {m.pinned && <span className="tag" title="Pinned"><Pin size={12} /></span>}
                        </div>
                      )}
                      {m.forwarded && <div className="forwarded"><Forward size={14} /> Forwarded</div>}
                      {editing?.id === m.id ? (
                        <div className="edit-box">
                          <input
                            autoFocus
                            aria-label="Edit message"
                            value={editing.text}
                            maxLength={4000}
                            onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                            onKeyDown={(e) => {
                              if (e.key === 'Escape') setEditing(null);
                              if (e.key === 'Enter') void saveEdit();
                            }}
                          />
                          <small className="muted">Escape to <button className="link" onClick={() => setEditing(null)}>cancel</button> · Enter to <button className="link" onClick={() => void saveEdit()}>save</button></small>
                        </div>
                      ) : (
                        body(m)
                      )}
                    </>
                  )}
                  {!!m.reactions?.length && (
                    <div className="reactions">
                      {m.reactions.map((r) => {
                        const mine = r.userIds.includes(me.id);
                        return (
                          <button key={r.emoji} className={`reaction ${mine ? 'mine' : ''}`} aria-pressed={mine} aria-label={`${r.emoji} ${r.userIds.length}`} onClick={() => react(m, r.emoji)}>
                            {r.emoji} <span>{r.userIds.length}</span>
                          </button>
                        );
                      })}
                      <button className="reaction add" aria-label="Add reaction" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setPicker({ m, x: b.right, y: b.bottom + 4 }); }}>
                        <Smile size={16} />
                      </button>
                    </div>
                  )}
                </div>
              </div>
              <div className="msg-tools" role="toolbar" aria-label="Message actions">
                {QUICK_REACTIONS.map((e) => (
                  <button key={e} className="tool emoji" aria-label={`React ${e}`} title={`React ${e}`} onClick={() => react(m, e)}>{e}</button>
                ))}
                <span className="tool-sep" />
                <button className="tool" aria-label="Add reaction" title="Add Reaction" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setPicker({ m, x: b.right, y: b.bottom + 4 }); }}><Smile /></button>
                <button className="tool" aria-label="Reply" title="Reply" onClick={() => startReply(m)}><Reply /></button>
                <button className="tool" aria-label="Forward" title="Forward" onClick={() => setForward(m)}><Forward /></button>
                <button className="tool" aria-label="More" title="More" onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); openMenu(m, b.left - 200, b.bottom + 4); }}><More /></button>
              </div>
            </article>
          );
        })}
      </div>
      <div className="typing">{props.typing ? `${props.typing} is typing…` : ''}</div>
      {replyTo && (
        <div className="reply-bar">
          <span>Replying to <strong>{nameOf(replyTo.author)}</strong></span>
          <button className="icon-btn" aria-label="Cancel reply" onClick={() => setReplyTo(null)}><Close size={14} /></button>
        </div>
      )}
      <div className="composer-wrap">
        {gifOpen && (
          <GifPicker
            onClose={() => setGifOpen(false)}
            onPick={async (g) => {
              setGifOpen(false);
              const r = await sendText(g.url, replyTo ? { replyToId: replyTo.id } : {});
              ack(r);
              if (r.ok) setReplyTo(null);
            }}
          />
        )}
        <form className="composer" onSubmit={send}>
          <label className="sr-only" htmlFor="composer">{placeholder}</label>
          <input
            id="composer"
            ref={inputRef}
            value={draft}
            placeholder={placeholder}
            autoComplete="off"
            maxLength={4000}
            onKeyDown={(e) => {
              if (e.key === 'ArrowUp' && !draft && lastMine) {
                e.preventDefault();
                setEditing({ id: lastMine.id, text: lastMine.content });
              }
              if (e.key === 'Escape' && replyTo) setReplyTo(null);
            }}
            onChange={(e) => {
              setDraft(e.target.value);
              if (Date.now() - lastTyping.current > 2500) {
                lastTyping.current = Date.now();
                socket.emit('typing', { channelId: props.channel.id });
              }
            }}
          />
          {props.gifs && (
            <button type="button" className={`btn gif-toggle ${gifOpen ? 'on' : ''}`} aria-label="GIFs" aria-expanded={gifOpen} onClick={() => setGifOpen((o) => !o)}>GIF</button>
          )}
          <button
            type="button"
            className="icon-btn"
            aria-label="Emoji"
            onClick={(e) => { const b = e.currentTarget.getBoundingClientRect(); setPicker({ m: null, x: b.right, y: b.top - 380 }); }}
          >
            <Smile />
          </button>
          <button className="primary" disabled={!draft.trim()}>Send</button>
        </form>
      </div>
      {error && <p className="error pad" role="alert">{error}</p>}

      {menu && (
        <ContextMenu
          title="Message"
          items={menuItems(menu.m)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          header={
            <div className="menu-reacts" role="group" aria-label="Quick reactions">
              {MENU_REACTIONS.map((e) => {
                const on = menu.m.reactions?.find((r) => r.emoji === e)?.userIds.includes(me.id) ?? false;
                return (
                  <button key={e} className={`menu-react ${on ? 'on' : ''}`} aria-label={`React ${e}`} aria-pressed={on} onClick={() => { react(menu.m, e); setMenu(null); }}>{e}</button>
                );
              })}
            </div>
          }
        />
      )}
      {picker && (
        <EmojiPicker
          x={picker.x}
          y={picker.y}
          onClose={() => setPicker(null)}
          onPick={(e) => {
            if (picker.m) react(picker.m, e);
            else {
              setDraft((d) => d + e);
              inputRef.current?.focus();
            }
            setPicker(null);
          }}
        />
      )}
      {forward && (
        <ForwardModal
          preview={isGifUrl(forward.content) ? 'GIF' : forward.content}
          targets={props.forwardTargets}
          onClose={() => setForward(null)}
          onSend={async (channelId, note) => {
            const r = await socket.emitWithAck('message:send', { channelId, content: forward.content, forwarded: true });
            if (!r.ok) throw new Error(r.error ?? 'Could not forward.');
            if (note) await socket.emitWithAck('message:send', { channelId, content: note });
          }}
        />
      )}
    </section>
  );
}
