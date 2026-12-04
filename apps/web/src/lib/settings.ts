import type { RoutingPreference } from '@app/shared';
import { decryptSecret, encryptSecret } from './vault';

/**
 * The user's own SIP account on an external SBC or PBX.
 * Stored only on this device; the SipCord server never sees the password.
 */
export interface SipAccount {
  enabled: boolean;
  /** WebSocket address of the SBC/PBX, e.g. wss://sbc.example.com:7443 */
  wsServer: string;
  /** e.g. sip:1042@sbc.example.com */
  sipUri: string;
  /** Usually the extension or username; blank means the user part of sipUri */
  authUser: string;
  password: string;
  displayName: string;
  /** Also show this address on my profile so other SipCord users can call it */
  publishOnProfile: boolean;
}

export interface CallSettings {
  routing: RoutingPreference;
  /** Always send direct calls through the TURN relay (hides IP addresses) */
  forceRelay: boolean;
  noiseSuppression: boolean;
  echoCancellation: boolean;
  /** Chosen microphone and speaker (empty: the system default) */
  inputDeviceId?: string;
  outputDeviceId?: string;
}

const SIP_KEY = 'sipcord.sipAccount';
const CALL_KEY = 'sipcord.callSettings';

export const defaultSip: SipAccount = {
  enabled: false, wsServer: '', sipUri: '', authUser: '', password: '', displayName: '', publishOnProfile: false,
};
export const defaultCall: CallSettings = {
  routing: 'sip-first', forceRelay: false, noiseSuppression: true, echoCancellation: true,
};

function load<T>(key: string, fallback: T): T {
  try {
    return { ...fallback, ...JSON.parse(localStorage.getItem(key) ?? '{}') };
  } catch {
    return fallback;
  }
}

/** Loads the SIP account and decrypts its password. */
export async function loadSip(): Promise<SipAccount> {
  const stored = load<SipAccount & { passwordEnc?: string }>(SIP_KEY, { ...defaultSip, passwordEnc: '' });
  const { passwordEnc = '', ...rest } = stored;
  return { ...rest, password: await decryptSecret(passwordEnc) };
}

/** Saves the SIP account. The password is encrypted; it is never stored in plain text. */
export async function saveSip(s: SipAccount) {
  const { password, ...rest } = s;
  localStorage.setItem(SIP_KEY, JSON.stringify({ ...rest, password: '', passwordEnc: await encryptSecret(password) }));
}

/** SIP over plain ws:// is only allowed to this machine (for local testing). */
export function isSecureSipServer(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === 'wss:' || (u.protocol === 'ws:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname));
  } catch {
    return false;
  }
}
export const loadCallSettings = () => load(CALL_KEY, defaultCall);
export const saveCallSettings = (s: CallSettings) => localStorage.setItem(CALL_KEY, JSON.stringify(s));

// ---- SIP logins assigned by server admins ------------------------------------------
// Received peer-to-peer from an admin's app. Stored only on this device, password
// encrypted, and never shown in the UI. The SipCord server never has a copy.

export interface AssignedSip {
  wsServer: string;
  sipUri: string;
  authUser: string;
  password: string;
  displayName: string;
  serverName: string;
  assignedBy: string;
  assignedAt: string;
}

const ASSIGNED_KEY = 'sipcord.assignedSip';
type StoredAssigned = Omit<AssignedSip, 'password'> & { passwordEnc: string };

function readAssigned(): Record<string, StoredAssigned> {
  try {
    return JSON.parse(localStorage.getItem(ASSIGNED_KEY) ?? '{}');
  } catch {
    return {};
  }
}

export async function loadAssigned(): Promise<Record<string, AssignedSip>> {
  const out: Record<string, AssignedSip> = {};
  for (const [serverId, { passwordEnc, ...rest }] of Object.entries(readAssigned())) {
    out[serverId] = { ...rest, password: await decryptSecret(passwordEnc) };
  }
  return out;
}

/** What the UI may show about assigned logins: never the password. */
export function listAssigned(): Record<string, Omit<AssignedSip, 'password'>> {
  const out: Record<string, Omit<AssignedSip, 'password'>> = {};
  for (const [serverId, { passwordEnc: _p, ...rest }] of Object.entries(readAssigned())) out[serverId] = rest;
  return out;
}

export async function saveAssigned(serverId: string, a: AssignedSip) {
  const { password, ...rest } = a;
  const all = readAssigned();
  all[serverId] = { ...rest, passwordEnc: await encryptSecret(password) };
  localStorage.setItem(ASSIGNED_KEY, JSON.stringify(all));
}

export function wipeAssigned(serverId: string) {
  const all = readAssigned();
  delete all[serverId];
  localStorage.setItem(ASSIGNED_KEY, JSON.stringify(all));
}

/**
 * Per-device chat preferences: muted groups/channels (until a time, or -1 for "until I turn it back on"),
 * desktop notifications per group, and groups whose muted channels are hidden.
 */
export interface ChatPrefs {
  mutedUntil: Record<string, number>;
  notify: Record<string, 'all' | 'nothing'>;
  hideMuted: string[];
}
const PREFS_KEY = 'sipcord.chatPrefs';
const OLD_MUTED_KEY = 'sipcord.muted';

export function loadChatPrefs(): ChatPrefs {
  const empty: ChatPrefs = { mutedUntil: {}, notify: {}, hideMuted: [] };
  try {
    const v = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null');
    if (v) return { mutedUntil: v.mutedUntil ?? {}, notify: v.notify ?? {}, hideMuted: Array.isArray(v.hideMuted) ? v.hideMuted : [] };
    // Earlier versions stored plain lists of muted ids.
    const old = JSON.parse(localStorage.getItem(OLD_MUTED_KEY) ?? '{}');
    for (const id of [...(old.groups ?? []), ...(old.channels ?? [])]) empty.mutedUntil[id] = -1;
  } catch {
    /* start fresh */
  }
  return empty;
}

export function saveChatPrefs(p: ChatPrefs) {
  localStorage.setItem(PREFS_KEY, JSON.stringify(p));
}

export const isMutedNow = (p: ChatPrefs, id: string) => {
  const until = p.mutedUntil[id];
  return until === -1 || (until !== undefined && until > Date.now());
};
