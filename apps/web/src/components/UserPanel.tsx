import type { SipStatus } from '../calling/sip';
import type { VoiceState } from '../calling/controller';
import type { AppData } from './Shell';
import { Avatar } from './Avatar';
import { useState } from 'react';
import { loadCallSettings } from '../lib/settings';
import { ContextMenu, type MenuItem } from './Menus';
import { Chevron, Gear, Headphones, Keypad, Mic } from './icons';

export function sipLabel(s: SipStatus) {
  switch (s.state) {
    case 'registered': return { text: 'SIP registered', cls: 'ok' };
    case 'connecting': return { text: 'SIP connecting…', cls: 'warn' };
    case 'error': return { text: 'SIP error', cls: 'bad' };
    default: return { text: 'SIP off · direct calls only', cls: 'muted' };
  }
}

export function UserPanel({ data, sip, voice, selfMuted, deafened, onSettings, onDialer }: {
  data: AppData;
  sip: SipStatus;
  voice: VoiceState | null;
  selfMuted: boolean;
  deafened: boolean;
  onSettings: () => void;
  onDialer: () => void;
}) {
  const l = sipLabel(sip);
  const [menu, setMenu] = useState<{ title: string; items: MenuItem[]; x: number; y: number } | null>(null);

  async function pickDevice(kind: 'audioinput' | 'audiooutput', e: React.MouseEvent<HTMLButtonElement>) {
    const r = e.currentTarget.getBoundingClientRect();
    let devices = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
    devices = devices.filter((d) => d.kind === kind && d.deviceId !== 'communications');
    const cs = loadCallSettings();
    const current = (kind === 'audioinput' ? cs.inputDeviceId : cs.outputDeviceId) ?? '';
    const named = (d: MediaDeviceInfo, i: number) => d.label || `${kind === 'audioinput' ? 'Microphone' : 'Speaker'} ${i + 1}`;
    const items: MenuItem[] = [
      { label: 'System default', checked: !current || current === 'default', onSelect: () => void data.calls.setDevice(kind, '') },
      ...devices.filter((d) => d.deviceId && d.deviceId !== 'default').map((d, i) => ({ label: named(d, i), checked: current === d.deviceId, onSelect: () => void data.calls.setDevice(kind, d.deviceId) })),
    ];
    if (kind === 'audiooutput' && !('setSinkId' in HTMLMediaElement.prototype)) {
      items.splice(1); // this browser can't choose a speaker
      items.push({ label: 'This browser can only use the default speaker', onSelect: () => {} });
    } else if (items.length === 1 && !devices.some((d) => d.label)) {
      items.push({ label: 'Join a voice channel once to see device names', onSelect: () => {} });
    }
    setMenu({ title: kind === 'audioinput' ? 'Input device' : 'Output device', items, x: r.left - 120, y: r.top - 8 - 40 * items.length });
  }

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
        <div className="split-btn">
          <button className={`icon-btn ${selfMuted ? 'bad' : ''}`} onClick={() => data.calls.toggleVoiceMute()} aria-label={selfMuted ? 'Unmute' : 'Mute'} aria-pressed={selfMuted} title={selfMuted ? 'Unmute' : 'Mute'}>
            <Mic off={selfMuted} />
          </button>
          <button className="icon-btn chevron" onClick={(e) => void pickDevice('audioinput', e)} aria-label="Choose microphone" title="Input device"><Chevron size={12} /></button>
        </div>
        <div className="split-btn">
          <button className={`icon-btn ${deafened ? 'bad' : ''}`} onClick={() => data.calls.toggleDeafen()} aria-label={deafened ? 'Undeafen' : 'Deafen'} aria-pressed={deafened} title={deafened ? 'Undeafen' : 'Deafen'}>
            <Headphones off={deafened} />
          </button>
          <button className="icon-btn chevron" onClick={(e) => void pickDevice('audiooutput', e)} aria-label="Choose speaker" title="Output device"><Chevron size={12} /></button>
        </div>
        <button className="icon-btn" onClick={onDialer} aria-label="Open dialer" title="Dial a number"><Keypad /></button>
        <button className="icon-btn" onClick={onSettings} aria-label="Settings" title="Settings"><Gear /></button>
      </div>
      {menu && <ContextMenu title={menu.title} items={menu.items} x={menu.x} y={menu.y} onClose={() => setMenu(null)} />}
    </div>
  );
}
