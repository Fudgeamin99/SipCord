import crypto from 'node:crypto';
import { AccessToken, RoomServiceClient, SipClient, TrackSource, WebhookReceiver } from 'livekit-server-sdk';
import { ParticipantInfo_Kind, SIPMediaEncryption, type ParticipantInfo } from '@livekit/protocol';
import type { PublicUser, VoiceMember } from '@app/shared';
import { config } from './config';

export const ROOM_PREFIX = 'vc_';
const SIP_JOIN_WINDOW_MS = 60_000;
const TRUNK_NAME = 'sipcord-inbound';
const RULE_NAME = 'sipcord-voice-channels';

export const newSipKey = () => crypto.randomBytes(12).toString('base64url').replace(/[-_]/g, 'x');

interface ExpectedSipJoin {
  user: PublicUser;
  /** User part of the caller's SIP address, as their PBX will present it (From) */
  callerUser: string;
  until: number;
}

/**
 * Voice channels on a LiveKit media server, so SIP callers (via their own SBC/PBX)
 * and app users (WebRTC) share one room.
 *
 * SIP join security: a channel's SIP address contains a secret key, and each SIP
 * join must be announced by the signed-in app first ("ticket"). A SIP participant
 * that arrives without a matching ticket within 60 seconds is removed.
 */
export class VoiceBridge {
  readonly enabled: boolean;
  private rooms?: RoomServiceClient;
  private sip?: SipClient;
  private webhooks?: WebhookReceiver;
  private expected = new Map<string, ExpectedSipJoin[]>();
  /** room -> identity -> member */
  private members = new Map<string, Map<string, VoiceMember>>();

  constructor(private onRoomChange: (room: string, members: VoiceMember[]) => void) {
    const c = config.livekit;
    this.enabled = !!(c.url && c.apiKey && c.apiSecret);
    if (!this.enabled) return;
    const http = c.apiUrl || c.url.replace(/^ws/, 'http');
    this.rooms = new RoomServiceClient(http, c.apiKey, c.apiSecret);
    this.sip = new SipClient(http, c.apiKey, c.apiSecret);
    this.webhooks = new WebhookReceiver(c.apiKey, c.apiSecret);
  }

  stats() {
    let sip = 0;
    let app = 0;
    let rooms = 0;
    for (const m of this.members.values()) {
      if (m.size) rooms++;
      for (const v of m.values()) v.via === 'sip' ? sip++ : app++;
    }
    return { voiceRooms: rooms, sipVoiceUsers: sip, appVoiceUsers: app };
  }

  /** Can the server reach the voice server right now? */
  async check(): Promise<{ ok: boolean; error?: string }> {
    if (!this.rooms) return { ok: false, error: 'Not set up' };
    try {
      await Promise.race([
        this.rooms.listRooms(),
        new Promise((_, rej) => setTimeout(() => rej(new Error('No answer within 3 seconds')), 3000)),
      ]);
      return { ok: true };
    } catch (e) {
      return { ok: false, error: (e as Error).message.slice(0, 200) };
    }
  }

  get sipEnabled() {
    return this.enabled && !!config.livekit.sipDomain;
  }

  roomName(sipKey: string) {
    return ROOM_PREFIX + sipKey;
  }

  sipAddress(sipKey: string) {
    return `sip:${sipKey}@${config.livekit.sipDomain}`;
  }

  /** WebRTC access for an app user: join, publish microphone only, listen. */
  async appToken(user: PublicUser, room: string): Promise<string> {
    const at = new AccessToken(config.livekit.apiKey, config.livekit.apiSecret, {
      identity: user.id,
      name: user.displayName,
      ttl: '10m',
      metadata: JSON.stringify({ userId: user.id }),
    });
    at.addGrant({
      room,
      roomJoin: true,
      canPublish: true,
      canPublishSources: [TrackSource.MICROPHONE],
      canSubscribe: true,
      canPublishData: false,
    });
    return at.toJwt();
  }

  /** Records that this user is about to dial in from their PBX. */
  expectSipJoin(room: string, user: PublicUser, callerUser: string) {
    const now = Date.now();
    const list = (this.expected.get(room) ?? []).filter((e) => e.until > now && e.user.id !== user.id);
    list.push({ user, callerUser: callerUser.toLowerCase(), until: now + SIP_JOIN_WINDOW_MS });
    this.expected.set(room, list);
  }

  membersOf(room: string): VoiceMember[] {
    return [...(this.members.get(room)?.values() ?? [])];
  }

  /** Handles a LiveKit webhook. Returns false if the signature is invalid. */
  async handleWebhook(body: string, auth: string | undefined): Promise<boolean> {
    let event;
    try {
      event = await this.webhooks!.receive(body, auth);
    } catch {
      return false;
    }
    const room = event.room?.name ?? '';
    if (!room.startsWith(ROOM_PREFIX)) return true;
    const p = event.participant;
    if (event.event === 'participant_joined' && p) await this.onJoined(room, p);
    if (event.event === 'participant_left' && p) this.onLeft(room, p.identity);
    if (event.event === 'room_finished') {
      this.members.delete(room);
      this.onRoomChange(room, []);
    }
    return true;
  }

  private async onJoined(room: string, p: ParticipantInfo) {
    if (p.kind !== ParticipantInfo_Kind.SIP) {
      // App users join with their user id as identity (set by appToken).
      let userId = p.identity;
      try {
        userId = JSON.parse(p.metadata || '{}').userId ?? p.identity;
      } catch {}
      this.setMember(room, p.identity, { id: userId, displayName: p.name || 'Someone', via: 'app' });
      return;
    }
    const caller = (p.attributes?.['sip.phoneNumber'] ?? '').toLowerCase();
    const now = Date.now();
    const list = (this.expected.get(room) ?? []).filter((e) => e.until > now);
    const idx = list.findIndex((e) => e.callerUser === caller);
    if (idx === -1) {
      // Nobody signed in to SipCord announced this call: refuse it.
      await this.rooms!.removeParticipant(room, p.identity).catch(() => {});
      return;
    }
    const [ticket] = list.splice(idx, 1); // one-time
    this.expected.set(room, list);
    await this.rooms!
      .updateParticipant(room, p.identity, { name: ticket.user.displayName, metadata: JSON.stringify({ userId: ticket.user.id }) })
      .catch(() => {});
    this.setMember(room, p.identity, { ...ticket.user, via: 'sip' });
  }

  private onLeft(room: string, identity: string) {
    const m = this.members.get(room);
    if (!m?.delete(identity)) return;
    if (m.size === 0) this.members.delete(room);
    this.onRoomChange(room, this.membersOf(room));
  }

  private setMember(room: string, identity: string, member: VoiceMember) {
    const m = this.members.get(room) ?? new Map<string, VoiceMember>();
    // Someone switching path (SIP -> app failover) should not appear twice.
    for (const [id, existing] of m) if (existing.id === member.id && id !== identity) m.delete(id);
    m.set(identity, member);
    this.members.set(room, m);
    this.onRoomChange(room, this.membersOf(room));
  }

  /** Makes sure LiveKit SIP routes calls to sip:<key>@<domain> into room vc_<key>. */
  async ensureSipRouting() {
    if (!this.sipEnabled || !this.sip) return;
    const trunks = await this.sip.listSipInboundTrunk();
    let trunk = trunks.find((t) => t.name === TRUNK_NAME);
    if (!trunk) {
      trunk = await this.sip.createSipInboundTrunk(TRUNK_NAME, [], {
        // Any SBC/PBX may dial in; the secret address + join ticket decide who stays.
        allowedAddresses: ['0.0.0.0/0'],
        mediaEncryption: config.livekit.requireSrtp
          ? SIPMediaEncryption.SIP_MEDIA_ENCRYPT_REQUIRE
          : SIPMediaEncryption.SIP_MEDIA_ENCRYPT_ALLOW,
      });
    }
    const rules = await this.sip.listSipDispatchRule();
    if (!rules.some((r) => r.name === RULE_NAME)) {
      await this.sip.createSipDispatchRule(
        { type: 'callee', roomPrefix: ROOM_PREFIX, randomize: false },
        { name: RULE_NAME, trunkIds: [trunk.sipTrunkId], hidePhoneNumber: false },
      );
    }
  }
}
