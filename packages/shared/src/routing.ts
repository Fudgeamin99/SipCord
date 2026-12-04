/**
 * Decides how a call is placed.
 *
 * - 'sip'    : through the user's own SIP account, registered on an external SBC/PBX
 * - 'direct' : in-app peer-to-peer WebRTC between two app users
 */
export type CallRoute = 'sip' | 'direct';

/** User setting from "How calls connect". */
export type RoutingPreference = 'sip-first' | 'sip-only' | 'direct-only';

export interface RouteInput {
  preference: RoutingPreference;
  /** Is the caller's SIP account currently registered? */
  sipRegistered: boolean;
  /** The target, either an app user or an external SIP address/number */
  target:
    | { kind: 'app-user'; online: boolean; publicSipUri?: string | null }
    | { kind: 'sip-address' };
}

export type RouteDecision =
  | { ok: true; route: CallRoute; reason: string }
  | { ok: false; reason: string };

export function chooseRoute(input: RouteInput): RouteDecision {
  const { preference, sipRegistered, target } = input;

  // External numbers and SIP addresses can only be reached over SIP.
  if (target.kind === 'sip-address') {
    if (preference === 'direct-only') {
      return { ok: false, reason: 'Calling SIP addresses needs SIP. Your settings allow direct calls only.' };
    }
    if (!sipRegistered) {
      return { ok: false, reason: 'Your SIP account is not registered. Check it in Settings > Voice & calling.' };
    }
    return { ok: true, route: 'sip', reason: 'External address, placed through your SIP account.' };
  }

  const targetHasSip = !!target.publicSipUri;
  const canSip = sipRegistered && targetHasSip;
  const canDirect = target.online;

  switch (preference) {
    case 'direct-only':
      return canDirect
        ? { ok: true, route: 'direct', reason: 'Direct in-app call.' }
        : { ok: false, reason: 'They are offline, and direct calls need both people online.' };
    case 'sip-only':
      if (canSip) return { ok: true, route: 'sip', reason: 'Placed through your SIP account.' };
      return {
        ok: false,
        reason: !sipRegistered
          ? 'Your SIP account is not registered.'
          : 'They have no SIP address on their profile.',
      };
    case 'sip-first':
    default:
      if (canSip) return { ok: true, route: 'sip', reason: 'Placed through your SIP account.' };
      if (canDirect) {
        return {
          ok: true,
          route: 'direct',
          reason: !sipRegistered
            ? 'SIP is not registered, so this is a direct in-app call.'
            : 'They have no SIP address, so this is a direct in-app call.',
        };
      }
      return { ok: false, reason: 'They are offline and cannot be reached over SIP.' };
  }
}
