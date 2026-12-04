import { SessionState, type Invitation } from 'sip.js';
import { chooseRoute, type PublicUser, type SignalPayload } from '@app/shared';
import type { AppSocket } from '../lib/socket';
import { loadCallSettings, loadSip, type SipAccount } from '../lib/settings';
import { getMicrophone, setMuted, stopStream } from './media';
import { PeerLink } from './peer';
import { SipClient, type SipStatus } from './sip';

export interface ActiveCall {
  id: string;
  route: 'sip' | 'direct';
  direction: 'in' | 'out';
  peerName: string;
  peerId?: string;
  status: 'ringing' | 'connecting' | 'active';
  startedAt?: number;
  muted: boolean;
  dmChannelId?: string;
  note: string;
}

export type IncomingCall =
  | { kind: 'direct'; callId: string; from: PublicUser }
  | { kind: 'sip'; inv: Invitation; from: string };

export interface VoiceState {
  channelId: string;
  users: PublicUser[];
  muted: boolean;
  connected: Record<string, RTCPeerConnectionState>;
}

export interface CallSnapshot {
  sip: SipStatus;
  call: ActiveCall | null;
  incoming: IncomingCall | null;
  voice: VoiceState | null;
  /** Who is in each voice channel (for the sidebar) */
  voiceRooms: Record<string, PublicUser[]>;
  error: string | null;
}

const uid = () => crypto.randomUUID();

/**
 * Owns every call in the app: SIP calls through the user's own SBC/PBX account,
 * direct in-app calls, and voice channels (peer-to-peer mesh).
 */
export class CallController {
  private snap: CallSnapshot = { sip: { state: 'off' }, call: null, incoming: null, voice: null, voiceRooms: {}, error: null };
  private listeners = new Set<() => void>();
  private sipClient?: SipClient;
  private iceServers: RTCIceServer[] = [];
  private mic: MediaStream | null = null;
  private direct?: PeerLink;
  private voicePeers = new Map<string, PeerLink>();
  private voiceMic: MediaStream | null = null;

  constructor(private socket: AppSocket, private me: PublicUser) {
    socket.on('call:incoming', (c) => {
      if (this.snap.call || this.snap.incoming) return; // busy: let it ring out
      this.set({ incoming: { kind: 'direct', callId: c.callId, from: c.from } });
    });
    socket.on('call:accepted', async ({ callId }) => {
      const call = this.snap.call;
      if (!call || call.id !== callId || !call.peerId) return;
      this.patchCall({ status: 'connecting' });
      try {
        await this.startDirectLink(call.id, call.peerId, true);
      } catch (e) {
        this.fail(e);
      }
    });
    socket.on('call:declined', ({ callId }) => {
      if (this.snap.call?.id === callId) this.endLocal('They declined the call.');
    });
    socket.on('call:ended', ({ callId }) => {
      if (this.snap.incoming?.kind === 'direct' && this.snap.incoming.callId === callId) this.set({ incoming: null });
      if (this.snap.call?.id === callId) this.endLocal();
    });
    socket.on('rtc:signal', (s) => this.onSignal(s));
    socket.on('voice:state', ({ channelId, users }) => {
      this.set({ voiceRooms: { ...this.snap.voiceRooms, [channelId]: users } });
      if (this.snap.voice?.channelId === channelId) this.set({ voice: { ...this.snap.voice, users } });
    });
    socket.on('voice:peer-joined', ({ channelId, user }) => {
      // The newcomer sends us an offer; we just get ready for it.
      if (this.snap.voice?.channelId === channelId && this.voiceMic) this.voiceLink(channelId, user.id);
    });
    socket.on('voice:peer-left', ({ channelId, userId }) => {
      if (this.snap.voice?.channelId !== channelId) return;
      this.voicePeers.get(userId)?.close();
      this.voicePeers.delete(userId);
    });
  }

  // ---- store plumbing ---------------------------------------------------------
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
  getSnapshot = () => this.snap;
  private set(p: Partial<CallSnapshot>) {
    this.snap = { ...this.snap, ...p };
    this.listeners.forEach((l) => l());
  }
  private patchCall(p: Partial<ActiveCall>) {
    if (this.snap.call) this.set({ call: { ...this.snap.call, ...p } });
  }
  private fail(e: unknown) {
    this.set({ error: e instanceof Error ? e.message : String(e) });
    this.endLocal();
  }
  clearError = () => this.set({ error: null });

  setIceServers(servers: RTCIceServer[]) {
    this.iceServers = servers;
  }

  // ---- SIP account -------------------------------------------------------------
  async connectSip(account?: SipAccount) {
    account ??= await loadSip();
    await this.sipClient?.stop();
    this.sipClient = undefined;
    if (!account.enabled || !account.sipUri || !account.wsServer) {
      this.set({ sip: { state: 'off' } });
      return;
    }
    const client = new SipClient(account, this.iceServers, {
      onStatus: (sip) => this.set({ sip }),
      onIncoming: (inv, from) => {
        if (this.snap.call || this.snap.incoming) {
          inv.reject({ statusCode: 486 }).catch(() => {});
          return;
        }
        inv.stateChange.addListener((s) => {
          if (s === SessionState.Terminated && this.snap.incoming?.kind === 'sip' && this.snap.incoming.inv === inv) {
            this.set({ incoming: null });
          }
        });
        this.set({ incoming: { kind: 'sip', inv, from } });
      },
    });
    this.sipClient = client;
    await client.start();
  }

  get sipRegistered() {
    return this.snap.sip.state === 'registered';
  }

  // ---- Placing calls ------------------------------------------------------------
  /** Calls another SipCord user, choosing SIP or direct by the user's settings. */
  async callUser(user: PublicUser, online: boolean, dmChannelId?: string) {
    if (this.snap.call) return this.set({ error: 'You are already in a call.' });
    const decision = chooseRoute({
      preference: loadCallSettings().routing,
      sipRegistered: this.sipRegistered,
      target: { kind: 'app-user', online, publicSipUri: user.publicSipUri },
    });
    if (!decision.ok) return this.set({ error: decision.reason });
    if (decision.route === 'sip') return this.callSip(user.publicSipUri!, user.displayName, decision.reason);

    const id = uid();
    this.set({
      call: { id, route: 'direct', direction: 'out', peerName: user.displayName, peerId: user.id, status: 'ringing', muted: false, dmChannelId, note: decision.reason },
    });
    const ack = await this.socket.emitWithAck('call:invite', { callId: id, to: user.id });
    if (!ack.ok) this.fail(new Error(ack.error ?? 'Could not start the call.'));
  }

  /** Dials a number, extension or SIP address through the user's SIP account. */
  dial(target: string) {
    if (this.snap.call) return this.set({ error: 'You are already in a call.' });
    const decision = chooseRoute({
      preference: loadCallSettings().routing,
      sipRegistered: this.sipRegistered,
      target: { kind: 'sip-address' },
    });
    if (!decision.ok) return this.set({ error: decision.reason });
    this.callSip(target, target, decision.reason);
  }

  private callSip(target: string, name: string, note: string) {
    const client = this.sipClient;
    if (!client) return this.set({ error: 'SIP is not connected.' });
    const id = uid();
    this.set({ call: { id, route: 'sip', direction: 'out', peerName: name, status: 'ringing', muted: false, note } });
    try {
      client.call(target, (s) => this.onSipState(id, s));
    } catch (e) {
      this.fail(e);
    }
  }

  private onSipState(id: string, s: SessionState) {
    if (this.snap.call?.id !== id) return;
    if (s === SessionState.Establishing) this.patchCall({ status: 'connecting' });
    if (s === SessionState.Established) this.patchCall({ status: 'active', startedAt: Date.now() });
    if (s === SessionState.Terminated) this.endLocal();
  }

  // ---- Answering ------------------------------------------------------------------
  async accept() {
    const inc = this.snap.incoming;
    if (!inc) return;
    this.set({ incoming: null });
    if (inc.kind === 'sip') {
      const id = uid();
      this.set({ call: { id, route: 'sip', direction: 'in', peerName: inc.from, status: 'connecting', muted: false, note: 'Incoming call on your SIP account.' } });
      try {
        await this.sipClient!.answer(inc.inv, (s) => this.onSipState(id, s));
      } catch (e) {
        this.fail(e);
      }
      return;
    }
    this.set({
      call: { id: inc.callId, route: 'direct', direction: 'in', peerName: inc.from.displayName, peerId: inc.from.id, status: 'connecting', muted: false, note: 'Direct in-app call.' },
    });
    try {
      await this.startDirectLink(inc.callId, inc.from.id, false);
      this.socket.emit('call:accept', { callId: inc.callId, to: inc.from.id });
    } catch (e) {
      this.socket.emit('call:decline', { callId: inc.callId, to: inc.from.id });
      this.fail(e);
    }
  }

  decline() {
    const inc = this.snap.incoming;
    if (!inc) return;
    this.set({ incoming: null });
    if (inc.kind === 'sip') inc.inv.reject({ statusCode: 603 }).catch(() => {});
    else this.socket.emit('call:decline', { callId: inc.callId, to: inc.from.id });
  }

  hangup() {
    const call = this.snap.call;
    if (!call) return;
    if (call.route === 'sip') this.sipClient?.hangup();
    else if (call.peerId) {
      const durationSec = call.startedAt ? (Date.now() - call.startedAt) / 1000 : 0;
      this.socket.emit('call:end', { callId: call.id, to: call.peerId, durationSec, dmChannelId: call.dmChannelId });
    }
    this.endLocal();
  }

  toggleMute() {
    const call = this.snap.call;
    if (!call) return;
    const muted = !call.muted;
    if (call.route === 'sip') this.sipClient?.setMuted(muted);
    else setMuted(this.mic, muted);
    this.patchCall({ muted });
  }

  sendDtmf(tone: string) {
    if (this.snap.call?.route === 'sip') this.sipClient?.sendDtmf(tone);
  }

  private endLocal(error?: string) {
    this.direct?.close();
    this.direct = undefined;
    stopStream(this.mic);
    this.mic = null;
    this.set({ call: null, ...(error ? { error } : {}) });
  }

  // ---- Direct (in-app) call media ---------------------------------------------------
  private async startDirectLink(callId: string, peerId: string, isCaller: boolean) {
    this.mic = await getMicrophone();
    const { forceRelay } = loadCallSettings();
    this.direct = new PeerLink({
      iceServers: this.iceServers,
      forceRelay,
      localStream: this.mic,
      send: (s) => this.socket.emit('rtc:signal', { callId, to: peerId, ...s }),
      onState: (st) => {
        if (st === 'connected' && this.snap.call?.status !== 'active') this.patchCall({ status: 'active', startedAt: Date.now() });
        if (st === 'failed') this.set({ error: 'The direct connection failed. A TURN relay may be needed on this network.' });
      },
    });
    if (isCaller) await this.direct.makeOffer();
  }

  private onSignal(s: SignalPayload) {
    if (s.channelId) {
      if (this.snap.voice?.channelId !== s.channelId || !this.voiceMic) return;
      const link = this.voicePeers.get(s.from) ?? this.voiceLink(s.channelId, s.from);
      link.handle(s).catch(() => {});
      return;
    }
    if (this.direct && this.snap.call?.id === s.callId) this.direct.handle(s).catch(() => {});
  }

  // ---- Voice channels ------------------------------------------------------------------
  async joinVoice(channelId: string) {
    if (this.snap.voice?.channelId === channelId) return;
    this.leaveVoice();
    try {
      this.voiceMic = await getMicrophone();
    } catch (e) {
      return this.set({ error: (e as Error).message });
    }
    this.set({ voice: { channelId, users: [this.me], muted: false, connected: {} } });
    const ack = await this.socket.emitWithAck('voice:join', channelId);
    if (!ack.ok) {
      this.leaveVoice();
      return this.set({ error: ack.error ?? 'Could not join the voice channel.' });
    }
    // We are the newcomer: offer to everyone already here.
    for (const u of ack.users ?? []) this.voiceLink(channelId, u.id).makeOffer().catch(() => {});
  }

  leaveVoice() {
    if (!this.snap.voice) return;
    this.socket.emit('voice:leave', this.snap.voice.channelId);
    this.voicePeers.forEach((p) => p.close());
    this.voicePeers.clear();
    stopStream(this.voiceMic);
    this.voiceMic = null;
    this.set({ voice: null });
  }

  toggleVoiceMute() {
    const v = this.snap.voice;
    if (!v) return;
    setMuted(this.voiceMic, !v.muted);
    this.set({ voice: { ...v, muted: !v.muted } });
  }

  private voiceLink(channelId: string, peerId: string) {
    this.voicePeers.get(peerId)?.close();
    const link = new PeerLink({
      iceServers: this.iceServers,
      forceRelay: loadCallSettings().forceRelay,
      localStream: this.voiceMic!,
      send: (s) => this.socket.emit('rtc:signal', { callId: channelId, channelId, to: peerId, ...s }),
      onState: (st) => {
        const v = this.snap.voice;
        if (v?.channelId === channelId) this.set({ voice: { ...v, connected: { ...v.connected, [peerId]: st } } });
      },
    });
    this.voicePeers.set(peerId, link);
    return link;
  }

  async dispose() {
    this.hangup();
    this.leaveVoice();
    await this.sipClient?.stop();
  }
}
