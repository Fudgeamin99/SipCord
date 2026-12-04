import type { SipStatus } from '../calling/sip';
import type { VoiceState } from '../calling/controller';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { Gear, Keypad, Mic } from './icons';

export function sipLabel(s: SipStatus) {
  switch (s.state) {
    case 'registered': return { text: 'SIP registered', cls: 'ok' };
    case 'connecting': return { text: 'SIP connecting…', cls: 'warn' };
    case 'error': return { text: 'SIP error', cls: 'bad' };
    default: return { text: 'SIP off · direct calls only', cls: 'muted' };
  }
}

export function UserPanel({ data, sip, voice, onSettings, onDialer }: { data: AppData; sip: SipStatus; voice: VoiceState | null; onSettings: () => void; onDialer: () => void }) {
  const l = sipLabel(sip);
  return (
    <div className="user-panel">
      {voice && (
        <div className="voice-connected">
          <span className="ok">Voice connected</span>
          <button className="link" onClick={() => data.calls.leaveVoice()}>Disconnect</button>
        </div>
      )}
      <div className="user-row">
        <Avatar user={data.me} size={34} online />
        <div className="who">
          <strong>{data.me.displayName}</strong>
          <small className={l.cls} title={sip.state === 'error' ? sip.message : undefined}>● {l.text}</small>
        </div>
        {voice && (
          <button className="icon-btn" onClick={data.calls.toggleVoiceMute} aria-label={voice.muted ? 'Unmute' : 'Mute'} aria-pressed={voice.muted}>
            <Mic off={voice.muted} />
          </button>
        )}
        <button className="icon-btn" onClick={onDialer} aria-label="Open dialer" title="Dial a number"><Keypad /></button>
        <button className="icon-btn" onClick={onSettings} aria-label="Settings" title="Settings"><Gear /></button>
      </div>
    </div>
  );
}
