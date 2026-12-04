import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import type { Channel, Message } from '@app/shared';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { Phone } from './icons';

const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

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
}) {
  const { socket } = props.data;
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const lastTyping = useRef(0);

  useEffect(() => {
    if (!props.messages) props.onLoad();
  }, [props.channel.id]); // eslint-disable-line react-hooks/exhaustive-deps

  useLayoutEffect(() => {
    listRef.current?.scrollTo({ top: listRef.current.scrollHeight });
  }, [props.messages?.length]);

  async function send(e: FormEvent) {
    e.preventDefault();
    const content = draft.trim();
    if (!content) return;
    setDraft('');
    const r = await socket.emitWithAck('message:send', { channelId: props.channel.id, content });
    if (!r.ok) {
      setError(r.error ?? 'Could not send.');
      setDraft(content);
    } else setError('');
  }

  const placeholder = props.channel.kind === 'dm' ? `Message ${props.title}` : `Message #${props.channel.name}`;

  return (
    <section className="chat">
      <header className="main-head">
        <h1>{props.title}</h1>
        {props.onCall && (
          <button className="btn" onClick={props.onCall} disabled={!props.canCall}>
            <Phone size={16} /> Call
          </button>
        )}
      </header>
      <div className="messages" ref={listRef} aria-live="polite">
        {!props.messages && <p className="muted pad">Loading…</p>}
        {props.messages?.length === 0 && <p className="muted pad">No messages yet. Say hello.</p>}
        {props.messages?.map((m, i) => {
          const prev = props.messages![i - 1];
          const grouped = prev && prev.author.id === m.author.id && m.kind === 'text' && prev.kind === 'text' &&
            +new Date(m.createdAt) - +new Date(prev.createdAt) < 5 * 60_000;
          if (m.kind === 'call') {
            return <div key={m.id} className="call-log"><Phone size={14} /> {m.content} · {time(m.createdAt)}</div>;
          }
          return (
            <article key={m.id} className={`msg ${grouped ? 'grouped' : ''}`}>
              {!grouped && <Avatar user={m.author} />}
              <div>
                {!grouped && (
                  <div className="msg-head"><strong title={props.nicknames?.[m.author.id] ? m.author.displayName : undefined}>{props.nicknames?.[m.author.id] ?? m.author.displayName}</strong> <time>{time(m.createdAt)}</time></div>
                )}
                <p>{m.content}</p>
              </div>
            </article>
          );
        })}
      </div>
      <div className="typing">{props.typing ? `${props.typing} is typing…` : ''}</div>
      <form className="composer" onSubmit={send}>
        <label className="sr-only" htmlFor="composer">{placeholder}</label>
        <input
          id="composer"
          value={draft}
          placeholder={placeholder}
          autoComplete="off"
          maxLength={4000}
          onChange={(e) => {
            setDraft(e.target.value);
            if (Date.now() - lastTyping.current > 2500) {
              lastTyping.current = Date.now();
              socket.emit('typing', { channelId: props.channel.id });
            }
          }}
        />
        <button className="primary" disabled={!draft.trim()}>Send</button>
      </form>
      {error && <p className="error pad" role="alert">{error}</p>}
    </section>
  );
}
