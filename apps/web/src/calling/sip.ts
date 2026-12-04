import {
  Invitation,
  Inviter,
  Registerer,
  RegistererState,
  Session,
  SessionState,
  UserAgent,
  Web,
} from 'sip.js';
import { sipDomain, toSipUri } from '@app/shared';
import { isSecureSipServer, type SipAccount } from '../lib/settings';
import { micConstraints, playStream } from './media';

export type SipStatus =
  | { state: 'off' }
  | { state: 'connecting' }
  | { state: 'registered' }
  | { state: 'error'; message: string };

export interface SipCallEvents {
  onIncoming(inv: Invitation, from: string): void;
  onStatus(s: SipStatus): void;
}

/**
 * Registers the user's own SIP account with their chosen SBC/PBX over WebSocket
 * and places/receives calls through it.
 */
export class SipClient {
  private ua?: UserAgent;
  private registerer?: Registerer;
  private stopAudio?: () => void;
  session?: Session;

  status: SipStatus = { state: 'off' };

  constructor(private account: SipAccount, private iceServers: RTCIceServer[], private events: SipCallEvents) {}

  private emitStatus(s: SipStatus) {
    this.status = s;
    this.events.onStatus(s);
  }

  get registered() {
    return this.status.state === 'registered';
  }

  get domain() {
    return sipDomain(this.account.sipUri);
  }

  /** The user part of my SIP address, which my PBX presents as the caller. */
  get callerUser() {
    return UserAgent.makeURI(this.account.sipUri)?.user ?? '';
  }

  get busy() {
    return !!this.session;
  }

  async start() {
    const a = this.account;
    const uri = UserAgent.makeURI(a.sipUri);
    if (!uri) return this.emitStatus({ state: 'error', message: 'Your SIP address is not valid.' });
    if (!isSecureSipServer(a.wsServer)) {
      return this.emitStatus({ state: 'error', message: 'Use a secure server address starting with wss://' });
    }
    this.emitStatus({ state: 'connecting' });
    this.ua = new UserAgent({
      uri,
      displayName: a.displayName || undefined,
      authorizationUsername: a.authUser || uri.user,
      authorizationPassword: a.password,
      transportOptions: { server: a.wsServer },
      logLevel: 'warn',
      sessionDescriptionHandlerFactoryOptions: {
        peerConnectionConfiguration: { iceServers: this.iceServers },
      },
      delegate: {
        onInvite: (inv) => {
          if (this.session) {
            inv.reject({ statusCode: 486 }); // busy
            return;
          }
          const from = inv.remoteIdentity.displayName || inv.remoteIdentity.uri.user || 'Unknown caller';
          this.events.onIncoming(inv, from);
        },
        onDisconnect: (err) => {
          if (err) this.emitStatus({ state: 'error', message: 'Lost connection to your SIP server.' });
        },
      },
    });
    try {
      await this.ua.start();
    } catch {
      return this.emitStatus({ state: 'error', message: 'Could not connect to your SIP server.' });
    }
    this.registerer = new Registerer(this.ua);
    this.registerer.stateChange.addListener((s) => {
      if (s === RegistererState.Registered) this.emitStatus({ state: 'registered' });
      if (s === RegistererState.Unregistered) this.emitStatus({ state: 'error', message: 'Not registered.' });
    });
    await this.registerer.register({
      requestDelegate: {
        onReject: (res) => {
          const code = res.message.statusCode;
          this.emitStatus({
            state: 'error',
            message: code === 401 || code === 403 ? 'Your SIP server rejected the username or password.' : `Registration failed (${code}).`,
          });
        },
      },
    });
  }

  async stop() {
    try {
      await this.registerer?.unregister();
    } catch {}
    await this.ua?.stop().catch(() => {});
    this.emitStatus({ state: 'off' });
  }

  /** Places a call to a number, extension or SIP address. */
  call(target: string, onState: (s: SessionState) => void): Inviter {
    if (!this.ua) throw new Error('SIP is not connected.');
    const uri = UserAgent.makeURI(toSipUri(target, this.domain));
    if (!uri) throw new Error('That address is not valid.');
    const inviter = new Inviter(this.ua, uri, {
      sessionDescriptionHandlerOptions: { constraints: { audio: micConstraints(), video: false } },
    });
    this.track(inviter, onState);
    inviter.invite().catch(() => onState(SessionState.Terminated));
    return inviter;
  }

  answer(inv: Invitation, onState: (s: SessionState) => void) {
    this.track(inv, onState);
    return inv.accept({ sessionDescriptionHandlerOptions: { constraints: { audio: micConstraints(), video: false } } });
  }

  hangup() {
    const s = this.session;
    if (!s) return;
    if (s.state === SessionState.Established) s.bye().catch(() => {});
    else if (s instanceof Inviter) s.cancel().catch(() => {});
    else if (s instanceof Invitation) s.reject().catch(() => {});
  }

  setMuted(muted: boolean) {
    const pc = (this.session?.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined)?.peerConnection;
    pc?.getSenders().forEach((s) => s.track && (s.track.enabled = !muted));
  }

  sendDtmf(tone: string) {
    const sdh = this.session?.sessionDescriptionHandler as Web.SessionDescriptionHandler | undefined;
    sdh?.sendDtmf(tone);
  }

  private track(session: Session, onState: (s: SessionState) => void) {
    this.session = session;
    session.stateChange.addListener((state) => {
      if (state === SessionState.Established) {
        const sdh = session.sessionDescriptionHandler as Web.SessionDescriptionHandler;
        this.stopAudio = playStream(sdh.remoteMediaStream);
      }
      if (state === SessionState.Terminated) {
        this.stopAudio?.();
        this.stopAudio = undefined;
        if (this.session === session) this.session = undefined;
      }
      onState(state);
    });
  }
}
