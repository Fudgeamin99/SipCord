import { useEffect, useState, type FormEvent } from 'react';
import type { ActiveCall, IncomingCall } from '../calling/controller';
import type { SipStatus } from '../calling/sip';
import type { AppData } from './Shell';
import { Modal } from './Modal';
import { HangUp, Keypad, Mic, Phone } from './icons';

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

function useClock(start?: number) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!start) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [start]);
  if (!start) return '';
  const s = Math.floor((Date.now() - start) / 1000);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export function CallOverlay({ data, call, incoming }: { data: AppData; call: ActiveCall | null; incoming: IncomingCall | null }) {
  const { calls } = data;
  const [pad, setPad] = useState(false);
  const clock = useClock(call?.startedAt);

  if (incoming) {
    const name = incoming.kind === 'sip' ? incoming.from : incoming.from.displayName;
    return (
      <div className="call-card ringing" role="alertdialog" aria-label={`Incoming call from ${name}`}>
        <div className="call-kind">{incoming.kind === 'sip' ? 'Incoming SIP call' : 'Incoming SipCord call'}</div>
        <div className="call-name">{name}</div>
        <div className="row">
          <button className="round danger" onClick={() => calls.decline()}>Decline</button>
          <button className="round accept" onClick={() => calls.accept()}><Phone size={16} /> Accept</button>
        </div>
      </div>
    );
  }
  if (!call) return null;

  return (
    <div className="call-card" role="region" aria-label="Current call">
      <div className="call-kind">
        <span className={`chip ${call.route}`}>{call.route === 'sip' ? 'SIP call' : 'Direct call'}</span>
        {call.status === 'active' ? clock : call.status === 'ringing' ? 'Ringing…' : 'Connecting…'}
      </div>
      <div className="call-name">{call.peerName}</div>
      <div className="muted small">{call.note}</div>
      {pad && call.route === 'sip' && (
        <div className="keypad">
          {KEYS.map((k) => <button key={k} onClick={() => calls.sendDtmf(k)}>{k}</button>)}
        </div>
      )}
      <div className="row">
        <button className={`round ${call.muted ? 'on' : ''}`} onClick={() => calls.toggleMute()} aria-pressed={call.muted}><Mic off={call.muted} size={16} /> {call.muted ? 'Unmute' : 'Mute'}</button>
        {call.route === 'sip' && <button className="round" onClick={() => setPad((p) => !p)} aria-pressed={pad}><Keypad size={16} /> Keypad</button>}
        <button className="round danger" onClick={() => calls.hangup()}><HangUp size={16} /> End</button>
      </div>
    </div>
  );
}

export function DialerModal({ data, sip, onClose, onOpenSettings }: { data: AppData; sip: SipStatus; onClose: () => void; onOpenSettings: () => void }) {
  const [target, setTarget] = useState('');
  const ready = sip.state === 'registered';

  function dial(e: FormEvent) {
    e.preventDefault();
    if (!target.trim()) return;
    data.calls.dial(target);
    onClose();
  }

  return (
    <Modal title="Dial a number" onClose={onClose}>
      {!ready && (
        <div className="banner warn">
          Dialing numbers and extensions needs your SIP account. <button className="link" onClick={onOpenSettings}>Set it up in Settings</button>
        </div>
      )}
      <form onSubmit={dial} className="stack">
        <label>Number, extension or SIP address<input value={target} onChange={(e) => setTarget(e.target.value)} placeholder="1001, +44 20 7946 0000 or sip:alice@example.com" autoFocus /></label>
        <div className="keypad">
          {KEYS.map((k) => <button type="button" key={k} onClick={() => setTarget((t) => t + k)}>{k}</button>)}
        </div>
        <button className="primary" disabled={!ready || !target.trim()}><Phone size={16} /> Call</button>
      </form>
    </Modal>
  );
}
