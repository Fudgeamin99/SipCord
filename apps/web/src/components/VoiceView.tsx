import type { Channel, PublicUser, VoiceMember } from '@app/shared';
import type { VoiceState } from '../calling/controller';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { Mic } from './icons';

const VIA_LABEL: Record<VoiceMember['via'], string> = {
  sip: 'via SBC/PBX',
  app: 'in app',
  p2p: 'peer-to-peer',
};

const MY_MODE: Record<VoiceState['via'], { title: string; cls: string }> = {
  connecting: { title: 'Connecting…', cls: 'warn' },
  sip: { title: 'Connected through your SBC/PBX (SIP)', cls: 'ok' },
  app: { title: 'Connected through the app', cls: 'ok' },
  p2p: { title: 'Peer-to-peer fallback', cls: 'warn' },
};

export function VoiceView({ data, channel, voice, rooms }: { data: AppData; channel: Channel; voice: VoiceState | null; members: PublicUser[]; rooms: Record<string, VoiceMember[]> }) {
  const { calls, me } = data;
  const here = voice?.channelId === channel.id;
  const users = here ? voice!.users : rooms[channel.id] ?? [];
  const mode = here ? MY_MODE[voice!.via] : null;

  return (
    <section className="voice">
      <header className="main-head">
        <h1>{channel.name}</h1>
        <span className="muted">{users.length} connected</span>
      </header>
      {here && mode && (
        <div className="banner info" role="status">
          <strong className={mode.cls}>{mode.title}</strong>
          {voice!.note && <span>{voice!.note}</span>}
        </div>
      )}
      {users.length > 0 && (
        <div className="tiles">
          {users.map((u) => {
            const p2pState = voice?.via === 'p2p' && u.id !== me.id ? voice.connected[u.id] : undefined;
            return (
              <div key={u.id} className="tile">
                <Avatar user={u} size={72} />
                <strong>{u.displayName}{u.id === me.id ? ' (you)' : ''}</strong>
                <small className={`via ${u.via}`}>{VIA_LABEL[u.via]}{p2pState && p2pState !== 'connected' ? ` · ${p2pState}` : ''}</small>
              </div>
            );
          })}
        </div>
      )}
      {here ? (
        <div className="call-controls">
          <button className={`round ${voice!.muted ? 'on' : ''}`} onClick={calls.toggleVoiceMute} aria-pressed={voice!.muted}>
            <Mic off={voice!.muted} /> {voice!.muted ? 'Unmute' : 'Mute'}
          </button>
          <button className="round danger" onClick={() => calls.leaveVoice()}>Leave</button>
        </div>
      ) : (
        <div className="empty">
          <p>{users.length ? 'Hop in, anyone can join or leave at any time.' : 'Nobody is here yet.'}</p>
          <button className="primary" onClick={() => calls.joinVoice(channel.id, channel.serverId)}>Join voice</button>
        </div>
      )}
    </section>
  );
}
