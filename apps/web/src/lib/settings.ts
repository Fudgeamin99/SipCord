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
}

const SIP_KEY = 'sipcord.sipAccount';
const CALL_KEY = 'sipcord.callSettings';

export const defaultSip: SipAccount = {
  enabled: false, wsServer: '', sipUri: '', authUser: '', password: '', displayName: '', publishOnProfile: true,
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
