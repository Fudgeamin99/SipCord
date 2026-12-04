export type ID = string;

export interface PublicUser {
  id: ID;
  displayName: string;
  /** Optional SIP address other people can dial, e.g. sip:1042@pbx.example.com */
  publicSipUri?: string | null;
}

export type PresenceStatus = 'online' | 'offline';

/** How someone is connected to a voice channel */
export type VoiceVia = 'sip' | 'app' | 'p2p';
export interface VoiceMember extends PublicUser {
  via: VoiceVia;
}

export interface ServerSummary {
  id: ID;
  name: string;
  ownerId: ID;
  inviteCode: string;
}

export type ChannelKind = 'text' | 'voice' | 'dm';

export interface Channel {
  id: ID;
  serverId: ID | null;
  name: string;
  kind: ChannelKind;
  position: number;
  /** For DMs: the people in the conversation */
  participants?: PublicUser[];
}

export interface Message {
  id: ID;
  channelId: ID;
  author: PublicUser;
  content: string;
  /** 'text' for normal messages, 'call' for call log entries, 'join' when someone joins a group */
  kind: 'text' | 'call' | 'join';
  createdAt: string;
  editedAt?: string | null;
  forwarded?: boolean;
  pinned?: boolean;
  /** The message this one replies to (null if that message was deleted) */
  replyTo?: { id: ID; author: PublicUser; content: string } | null;
  reactions?: Reaction[];
}

export interface Reaction {
  emoji: string;
  userIds: ID[];
}

/** One GIF from the GIF search. */
export interface Gif {
  id: string;
  title: string;
  /** Full-size GIF, sent in the message */
  url: string;
  /** Small preview for the picker */
  preview: string;
  width: number;
  height: number;
}

export type MemberRole = 'owner' | 'admin' | 'member';

export interface ServerMember extends PublicUser {
  role: MemberRole;
  /** Name shown in this group instead of displayName */
  nickname?: string | null;
}

export interface ServerDetail extends ServerSummary {
  channels: Channel[];
  members: ServerMember[];
}

/**
 * SIP login handover. The SipCord server only introduces the admin's and member's
 * apps and relays WebRTC signaling; the SIP details travel over an encrypted
 * peer-to-peer data channel and never pass through or get stored on the server.
 */
export interface ProvisionRequest {
  provisionId: string;
  serverId: ID;
  serverName: string;
  from: PublicUser;
}

export interface ProvisionSignal {
  provisionId: string;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

/** The only message type sent over the provisioning data channel */
export interface SipLoginPayload {
  type: 'sip-login';
  serverId: ID;
  account: {
    wsServer: string;
    sipUri: string;
    authUser: string;
    password: string;
    displayName: string;
  };
}

/** WebRTC signaling payloads, relayed by the server between app users. */
export interface SignalPayload {
  callId: string;
  from: ID;
  to: ID;
  /** For voice channels, the channel id; for 1:1 calls, undefined */
  channelId?: ID;
  description?: RTCSessionDescriptionInit;
  candidate?: RTCIceCandidateInit;
}

export interface CallInvite {
  callId: string;
  from: PublicUser;
  to: ID;
}

export interface ServerToClientEvents {
  'message:new': (m: Message) => void;
  /** Edited, reacted to, or pinned */
  'message:updated': (m: Message) => void;
  'message:deleted': (p: { channelId: ID; messageId: ID }) => void;
  'presence:update': (p: { userId: ID; status: PresenceStatus }) => void;
  'presence:snapshot': (p: { online: ID[] }) => void;
  'typing': (p: { channelId: ID; user: PublicUser }) => void;
  'channel:created': (c: Channel) => void;
  'channel:updated': (c: Channel) => void;
  'channel:deleted': (p: { serverId: ID; channelId: ID }) => void;
  'member:joined': (p: { serverId: ID; user: ServerMember }) => void;
  'member:role': (p: { serverId: ID; userId: ID; role: MemberRole }) => void;
  'member:left': (p: { serverId: ID; userId: ID }) => void;
  'member:nickname': (p: { serverId: ID; userId: ID; nickname: string | null }) => void;
  'server:updated': (s: ServerSummary) => void;
  'prov:request': (r: ProvisionRequest) => void;
  'prov:signal': (s: ProvisionSignal) => void;
  'prov:cancelled': (p: { provisionId: string }) => void;
  'prov:wipe': (p: { serverId: ID }) => void;
  'call:incoming': (c: CallInvite) => void;
  'call:accepted': (p: { callId: string; by: ID }) => void;
  'call:declined': (p: { callId: string; by: ID }) => void;
  'call:ended': (p: { callId: string; by: ID }) => void;
  'rtc:signal': (s: SignalPayload) => void;
  'voice:state': (p: { channelId: ID; users: VoiceMember[] }) => void;
  'voice:peer-joined': (p: { channelId: ID; user: PublicUser }) => void;
  'voice:peer-left': (p: { channelId: ID; userId: ID }) => void;
  'error:message': (p: { message: string }) => void;
}

export interface ClientToServerEvents {
  'channel:open': (channelId: ID) => void;
  'message:send': (p: { channelId: ID; content: string; replyToId?: ID; forwarded?: boolean }, ack: (r: { ok: boolean; error?: string }) => void) => void;
  'message:edit': (p: { messageId: ID; content: string }, ack: (r: { ok: boolean; error?: string }) => void) => void;
  'message:delete': (p: { messageId: ID }, ack: (r: { ok: boolean; error?: string }) => void) => void;
  'message:react': (p: { messageId: ID; emoji: string; on: boolean }, ack: (r: { ok: boolean; error?: string }) => void) => void;
  'message:pin': (p: { messageId: ID; pinned: boolean }, ack: (r: { ok: boolean; error?: string }) => void) => void;
  'typing': (p: { channelId: ID }) => void;
  'call:invite': (p: { callId: string; to: ID }, ack: (r: { ok: boolean; error?: string }) => void) => void;
  'call:accept': (p: { callId: string; to: ID }) => void;
  'call:decline': (p: { callId: string; to: ID }) => void;
  'call:end': (p: { callId: string; to: ID; durationSec?: number; dmChannelId?: ID }) => void;
  'rtc:signal': (s: Omit<SignalPayload, 'from'>) => void;
  'voice:join': (channelId: ID, ack: (r: { ok: boolean; users?: PublicUser[]; error?: string }) => void) => void;
  'voice:leave': (channelId: ID) => void;
  'prov:start': (p: { serverId: ID; to: ID }, ack: (r: { ok: boolean; provisionId?: string; error?: string }) => void) => void;
  'prov:signal': (s: ProvisionSignal) => void;
  'prov:finish': (p: { provisionId: string }) => void;
  'prov:revoke': (p: { serverId: ID; to: ID }, ack: (r: { ok: boolean; delivered?: boolean; error?: string }) => void) => void;
  'prov:wiped': (p: { serverId: ID }) => void;
  /** Ask for any deletes that were queued while offline */
  'prov:pending': () => void;
}

export interface IceServerConfig {
  urls: string | string[];
  username?: string;
  credential?: string;
}
