import { SessionState, type Invitation } from 'sip.js';
import { Room, RoomEvent, Track, DisconnectReason } from 'livekit-client';
import { chooseRoute, type PublicUser, type SignalPayload, type VoiceMember } from '@app/shared';
import { api } from '../lib/api';
import type { AppSocket } from '../lib/socket';
import { loadAssigned, loadCallSettings, loadSip, saveCallSettings, type SipAccount } from '../lib/settings';
import { getMicrophone, refreshOutputs, registerOutput, setDeafened, setMuted, stopStream } from './media';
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
  | { kind: 'sip'; inv: Invitation; from: string; client: SipClient; line?: string };

export interface VoiceState {
  channelId: string;
  users: VoiceMember[];
  muted: boolean;
  /** How *I* am connected: through my SBC/PBX, the app to the voice server, or peer-to-peer */
  via: 'connecting' | 'sip' | 'app' | 'p2p';
  note?: string;
  /** Peer-to-peer mode only: connection state per peer */
  connected: Record<string, RTCPeerConnectionState>;
}

export interface CallSnapshot {
  sip: SipStatus;
  call: ActiveCall | null;
  incoming: IncomingCall | null;
  voice: VoiceState | null;
  /** Who is in each voice channel (for the sidebar) */
  voiceRooms: Record<string, VoiceMember[]>;
  error: string | null;
  /** SIP logins assigned by server admins, by server id */
  assignedSip: Record<string, SipStatus>;
  /** Short notices, e.g. "Game Squad's admins sent you a SIP login" */
  notice: string | null;
  /** My microphone is off (carries across voice channels) */
  selfMuted: boolean;
  /** I hear nothing (and my microphone is off) */
  deafened: boolean;
}

const uid = () => crypto.randomUUID();

/**
 * Owns every call in the app: SIP calls through the user's own SBC/PBX account,
 * direct in-app calls, and voice channels (peer-to-peer mesh).
 */
export class CallController {
  private snap: CallSnapshot = { sip: { state: 'off' }, call: null, incoming: null, voice: null, voiceRooms: {}, error: null, assignedSip: {}, notice: null, selfMuted: false, deafened: false };
  private listeners = new Set<() => void>();
  private sipClient?: SipClient;
  /** Admin-assigned SIP logins, one per server */
  private assignedClients = new Map<string, SipClient>();
  /** The SIP line the current 1:1 call is on */
  private callLine?: SipClient;
  /** The SIP line a voice channel is using */
  private voiceSip?: SipClient;
  private iceServers: RTCIceServer[] = [];
  private mic: MediaStream | null = null;
  private direct?: PeerLink;
  private voicePeers = new Map<string, PeerLink>();
  private voiceMic: MediaStream | null = null;
  private lkRoom?: Room;
  private bridge = { bridge: false, sip: false };
  /** Bumped on every join/leave so late callbacks from an old attempt are ignored */
  private voiceEpoch = 0;
  /** True while the SIP session belongs to a voice channel (not a 1:1 call) */
  private voiceOwnsSip = false;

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

  get ice() {
    return this.iceServers;
  }

  setIceServers(servers: RTCIceServer[]) {
    this.iceServers = servers;
  }

  setVoiceBridge(cfg: { bridge: boolean; sip: boolean }) {
    this.bridge = cfg;
  }

  // ---- SIP accounts --------------------------------------------------------------
  /** The user's own SIP account (Settings). */
  async connectSip(account?: SipAccount) {
    account ??= await loadSip();
    await this.sipClient?.stop();
    this.sipClient = undefined;
    if (!account.enabled || !account.sipUri || !account.wsServer) {
      this.set({ sip: { state: 'off' } });
      return;
    }
    const client = this.makeSipClient(account, (sip) => this.set({ sip }));
    this.sipClient = client;
    await client.start();
  }

  /** (Re)connects the SIP logins that server admins assigned to this device. */
  async connectAssignedSip(onlyServerId?: string) {
    const all = await loadAssigned();
    const ids = onlyServerId ? [onlyServerId] : [...new Set([...this.assignedClients.keys(), ...Object.keys(all)])];
    for (const serverId of ids) {
      await this.assignedClients.get(serverId)?.stop().catch(() => {});
      this.assignedClients.delete(serverId);
      const a = all[serverId];
      if (!a) {
        const { [serverId]: _, ...rest } = this.snap.assignedSip;
        this.set({ assignedSip: rest });
        continue;
      }
      const client = this.makeSipClient(
        { ...a, enabled: true, publishOnProfile: false },
        (st) => this.set({ assignedSip: { ...this.snap.assignedSip, [serverId]: st } }),
        a.serverName,
      );
      this.assignedClients.set(serverId, client);
      client.start().catch(() => {});
    }
  }

  notify(notice: string | null) {
    this.set({ notice });
  }

  private makeSipClient(account: SipAccount, onStatus: (s: SipStatus) => void, line?: string) {
    const client: SipClient = new SipClient(account, this.iceServers, {
      onStatus,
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
        this.set({ incoming: { kind: 'sip', inv, from, client, line } });
      },
    });
    return client;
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
    if (client.busy) return this.set({ error: 'Your SIP line is in use by a voice channel. Leave it first.' });
    const id = uid();
    this.set({ call: { id, route: 'sip', direction: 'out', peerName: name, status: 'ringing', muted: false, note } });
    try {
      this.callLine = client;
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
      this.set({ call: { id, route: 'sip', direction: 'in', peerName: inc.from, status: 'connecting', muted: false, note: inc.line ? `Incoming call on the SIP login from ${inc.line}.` : 'Incoming call on your SIP account.' } });
      try {
        this.callLine = inc.client;
        await inc.client.answer(inc.inv, (s) => this.onSipState(id, s));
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
    if (call.route === 'sip') this.callLine?.hangup();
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
    if (call.route === 'sip') this.callLine?.setMuted(muted);
    else setMuted(this.mic, muted);
    this.patchCall({ muted });
  }

  sendDtmf(tone: string) {
    if (this.snap.call?.route === 'sip') this.callLine?.sendDtmf(tone);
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
  //
  // Order of preference:
  //   1. SIP: my app dials the channel's SIP address through MY SBC/PBX into the voice server
  //   2. App: I join the same voice-server room over WebRTC (also the failover if my SBC/PBX drops)
  //   3. Peer-to-peer mesh between app users (if the voice server itself is unavailable)
  // Everyone in 1 and 2 is in the same room, so SIP and non-SIP users hear each other.

  async joinVoice(channelId: string, serverId?: string | null) {
    if (this.snap.voice?.channelId === channelId) return;
    this.leaveVoice();
    const epoch = ++this.voiceEpoch;
    const pref = loadCallSettings().routing;
    this.set({ voice: { channelId, users: this.snap.voiceRooms[channelId] ?? [], muted: this.snap.selfMuted, via: 'connecting', connected: {} } });

    let note: string | undefined;
    if (this.bridge.bridge) {
      // A login assigned by this server's admins wins; otherwise the user's own account.
      const line = (serverId && this.assignedClients.get(serverId)?.registered ? this.assignedClients.get(serverId) : undefined) ?? this.sipClient;
      const canSip = this.bridge.sip && !!line?.registered && !line.busy && pref !== 'direct-only';
      if (canSip) {
        if (await this.joinVoiceViaSip(channelId, epoch, line!)) return;
        if (epoch !== this.voiceEpoch) return;
        if (pref === 'sip-only') {
          this.leaveVoice();
          return this.set({ error: 'Could not join this voice channel through your SIP account.' });
        }
        note = 'Your SBC/PBX did not connect, so you joined through the app.';
      }
      if (await this.joinVoiceViaApp(channelId, epoch, note)) return;
      if (epoch !== this.voiceEpoch) return;
      // Others are on the voice server, so it's up and only *I* can't reach it. Peer-to-peer would put
      // me in a separate group nobody else hears, so keep retrying the voice server instead.
      if ((this.snap.voiceRooms[channelId] ?? []).some((m) => m.via === 'app' || m.via === 'sip')) {
        return this.retryVoiceServer(channelId, epoch);
      }
      note = 'The voice server is unreachable, so you are connected peer-to-peer with other app users.';
    }
    if (pref === 'sip-only' && this.bridge.bridge) {
      this.leaveVoice();
      return this.set({ error: 'The voice server is unreachable and your settings allow SIP only.' });
    }
    await this.joinVoiceMesh(channelId, epoch, note);
  }

  private async joinVoiceViaSip(channelId: string, epoch: number, client: SipClient): Promise<boolean> {
    this.voiceSip = client;
    try {
      const r = await api<{ sipAddress: string }>(`/api/voice/${channelId}/join`, { body: { mode: 'sip', callerUser: client.callerUser } });
      if (epoch !== this.voiceEpoch) return false;
      const established = await new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), 15_000);
        let up = false;
        this.voiceOwnsSip = true;
        client.call(r.sipAddress, (state) => {
          if (state === SessionState.Terminated) this.voiceOwnsSip = false;
          if (state === SessionState.Established) {
            up = true;
            clearTimeout(timer);
            resolve(true);
          }
          if (state === SessionState.Terminated) {
            clearTimeout(timer);
            if (!up) resolve(false);
            // Dropped mid-call (SBC/PBX went down): fail over to the app path.
            else if (epoch === this.voiceEpoch && this.snap.voice?.via === 'sip') this.failoverFromSip(channelId);
          }
        });
      });
      if (!established || epoch !== this.voiceEpoch) {
        if (this.voiceOwnsSip) client.hangup();
        return false;
      }
      if (this.snap.selfMuted) client.setMuted(true);
      this.set({ voice: { ...this.snap.voice!, via: 'sip', note: 'Connected through your SBC/PBX.' } });
      return true;
    } catch {
      return false;
    }
  }

  private async failoverFromSip(channelId: string) {
    const epoch = ++this.voiceEpoch;
    this.set({ voice: { ...this.snap.voice!, via: 'connecting', note: 'Your SBC/PBX dropped the call. Reconnecting through the app…' } });
    if (await this.joinVoiceViaApp(channelId, epoch, 'Your SBC/PBX dropped the call, so you were moved to the app. You are still in the same channel.')) return;
    if (epoch === this.voiceEpoch) await this.joinVoiceMesh(channelId, epoch, 'Your SBC/PBX and the voice server are unreachable. Connected peer-to-peer with app users.');
  }

  private async joinVoiceViaApp(channelId: string, epoch: number, note?: string): Promise<boolean> {
    let room: Room | undefined;
    try {
      const { url, token } = await api<{ url: string; token: string }>(`/api/voice/${channelId}/join`, { body: { mode: 'app' } });
      if (epoch !== this.voiceEpoch) return false;
      const cs = loadCallSettings();
      room = new Room({ audioCaptureDefaults: { noiseSuppression: cs.noiseSuppression, echoCancellation: cs.echoCancellation, ...(cs.inputDeviceId ? { deviceId: cs.inputDeviceId } : {}) } });
      room.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach();
          el.setAttribute('data-sipcord-audio', '');
          document.body.appendChild(el);
          registerOutput(el);
        }
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => track.detach().forEach((el) => el.remove()));
      room.on(RoomEvent.Disconnected, (reason) => {
        if (this.lkRoom !== room || epoch !== this.voiceEpoch) return;
        this.lkRoom = undefined;
        if (reason === DisconnectReason.CLIENT_INITIATED) return;
        // Voice server lost: fall back to peer-to-peer with other app users.
        const e = ++this.voiceEpoch;
        this.joinVoiceMesh(channelId, e, 'Lost the voice server. Connected peer-to-peer with app users.');
      });
      await room.connect(url, token, { rtcConfig: cs.forceRelay ? { iceTransportPolicy: 'relay' } : undefined });
      if (epoch !== this.voiceEpoch) {
        await room.disconnect();
        return false;
      }
      await room.localParticipant.setMicrophoneEnabled(!this.snap.selfMuted);
      this.lkRoom = room;
      this.set({ voice: { ...this.snap.voice!, via: 'app', note: note ?? 'Connected to the voice server through the app.' } });
      return true;
    } catch {
      await room?.disconnect().catch(() => {});
      return false;
    }
  }

  private async retryVoiceServer(channelId: string, epoch: number, attempt = 1): Promise<void> {
    this.set({
      voice: {
        ...this.snap.voice!,
        via: 'connecting',
        note: "Can't reach the voice server from this device, but others are connected to it. Retrying… (check this device's network or the server's voice address)",
      },
    });
    await new Promise((r) => setTimeout(r, Math.min(30_000, 3_000 * attempt)));
    if (epoch !== this.voiceEpoch) return;
    if (await this.joinVoiceViaApp(channelId, epoch)) return;
    if (epoch === this.voiceEpoch) return this.retryVoiceServer(channelId, epoch, attempt + 1);
  }

  private async joinVoiceMesh(channelId: string, epoch: number, note?: string) {
    try {
      this.voiceMic = await getMicrophone();
    } catch (e) {
      this.leaveVoice();
      return this.set({ error: (e as Error).message });
    }
    if (epoch !== this.voiceEpoch) return stopStream(this.voiceMic);
    setMuted(this.voiceMic, this.snap.selfMuted);
    this.set({ voice: { ...this.snap.voice!, via: 'p2p', note: note ?? 'Connected peer-to-peer with other app users.' } });
    const ack = await this.socket.emitWithAck('voice:join', channelId);
    if (!ack.ok) {
      this.leaveVoice();
      return this.set({ error: ack.error ?? 'Could not join the voice channel.' });
    }
    // We are the newcomer: offer to everyone already here.
    for (const u of ack.users ?? []) this.voiceLink(channelId, u.id).makeOffer().catch(() => {});
  }

  leaveVoice() {
    const v = this.snap.voice;
    if (!v) return;
    this.voiceEpoch++;
    if (this.voiceOwnsSip) this.voiceSip?.hangup();
    this.voiceOwnsSip = false;
    this.lkRoom?.disconnect().catch(() => {});
    this.lkRoom = undefined;
    document.querySelectorAll('[data-sipcord-audio]').forEach((el) => el.remove());
    this.socket.emit('voice:leave', v.channelId);
    this.voicePeers.forEach((p) => p.close());
    this.voicePeers.clear();
    stopStream(this.voiceMic);
    this.voiceMic = null;
    this.set({ voice: null });
  }

  /** Mic on/off. Works with or without a voice channel; the choice carries into the next one. */
  toggleVoiceMute() {
    if (this.snap.deafened) return this.toggleDeafen(); // undeafening also unmutes, like other chat apps
    this.applySelfMute(!this.snap.selfMuted);
  }

  /** Hear nothing and turn the mic off; undeafen restores the mic as it was. */
  toggleDeafen() {
    const on = !this.snap.deafened;
    setDeafened(on);
    if (on) this.mutedBeforeDeafen = this.snap.selfMuted;
    this.set({ deafened: on });
    this.applySelfMute(on ? true : this.mutedBeforeDeafen);
  }

  private mutedBeforeDeafen = false;

  private applySelfMute(muted: boolean) {
    const v = this.snap.voice;
    if (v) {
      if (v.via === 'sip') this.voiceSip?.setMuted(muted);
      else if (v.via === 'app') this.lkRoom?.localParticipant.setMicrophoneEnabled(!muted).catch(() => {});
      else setMuted(this.voiceMic, muted);
    }
    this.set({ selfMuted: muted, ...(v ? { voice: { ...v, muted } } : {}) });
  }

  /** Switch microphone or speaker. Applies now where possible, otherwise from the next call. */
  async setDevice(kind: 'audioinput' | 'audiooutput', deviceId: string) {
    const cs = loadCallSettings();
    saveCallSettings(kind === 'audioinput' ? { ...cs, inputDeviceId: deviceId || undefined } : { ...cs, outputDeviceId: deviceId || undefined });
    if (kind === 'audiooutput') refreshOutputs();
    if (this.lkRoom) await this.lkRoom.switchActiveDevice(kind, deviceId || 'default').catch(() => {});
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
    for (const c of this.assignedClients.values()) await c.stop().catch(() => {});
  }
}
