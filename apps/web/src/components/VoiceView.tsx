import type { Channel, PublicUser } from '@app/shared';
import type { VoiceState } from '../calling/controller';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { Mic } from './icons';

export function VoiceView({ data, channel, voice }: { data: AppData; channel: Channel; voice: VoiceState | null; members: PublicUser[] }) {
  const { calls, me } = data;
  const here = voice?.channelId === channel.id;
  const users = here ? voice!.users : [];

  return (
    <section className="voice">
      <header className="main-head"><h1>{channel.name}</h1><span className="muted">{here ? `${users.length} connected` : 'Voice channel'}</span></header>
      <div className="banner info" role="status">
        <strong>Direct voice (peer-to-peer)</strong>
        <span>Audio goes straight between members, through a relay if a network needs it. Best for up to 8 people.</span>
      </div>
      {here ? (
        <>
          <div className="tiles">
            {users.map((u) => {
              const st = u.id === me.id ? 'you' : voice!.connected[u.id] ?? 'connecting';
              return (
                <div key={u.id} className="tile">
                  <Avatar user={u} size={72} />
                  <strong>{u.displayName}</strong>
                  <small className="muted">{u.id === me.id ? (voice!.muted ? 'you · muted' : 'you') : st}</small>
                </div>
              );
            })}
          </div>
          <div className="call-controls">
            <button className={`round ${voice!.muted ? 'on' : ''}`} onClick={calls.toggleVoiceMute} aria-pressed={voice!.muted}>
              <Mic off={voice!.muted} /> {voice!.muted ? 'Unmute' : 'Mute'}
            </button>
            <button className="round danger" onClick={() => calls.leaveVoice()}>Leave</button>
          </div>
        </>
      ) : (
        <div className="empty">
          <p>You are not in this channel.</p>
          <button className="primary" onClick={() => calls.joinVoice(channel.id)}>Join voice</button>
        </div>
      )}
    </section>
  );
}
