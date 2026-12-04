import { describe, expect, it, vi } from 'vitest';
import { ParticipantInfo_Kind } from '@livekit/protocol';

process.env.LIVEKIT_URL = 'wss://lk.test';
process.env.LIVEKIT_API_KEY = 'key';
process.env.LIVEKIT_API_SECRET = 'secret-secret-secret-secret-secret';
process.env.LIVEKIT_SIP_DOMAIN = 'voice-sip.test';
const { VoiceBridge } = await import('./voiceBridge');

function setup() {
  const changes: any[] = [];
  const bridge = new VoiceBridge((room, members) => changes.push({ room, members }));
  const removed: string[] = [];
  const named: Record<string, string> = {};
  (bridge as any).rooms = {
    removeParticipant: vi.fn(async (_room: string, id: string) => void removed.push(id)),
    updateParticipant: vi.fn(async (_room: string, id: string, o: any) => void (named[id] = o.name)),
  };
  const send = (event: string, participant: any) => {
    (bridge as any).webhooks = { receive: async () => ({ event, room: { name: 'vc_KEY' }, participant }) };
    return bridge.handleWebhook('{}', 'sig');
  };
  return { bridge, changes, removed, named, send };
}

const alice = { id: 'u-alice', displayName: 'Alice' };
const sipJoin = (identity: string, num: string) => ({ identity, kind: ParticipantInfo_Kind.SIP, attributes: { 'sip.phoneNumber': num } });
const appJoin = (id: string, name: string) => ({ identity: id, name, kind: ParticipantInfo_Kind.STANDARD, metadata: JSON.stringify({ userId: id }) });

describe('VoiceBridge', () => {
  it('builds the room name and SIP address from the channel key', () => {
    const { bridge } = setup();
    expect(bridge.roomName('KEY')).toBe('vc_KEY');
    expect(bridge.sipAddress('KEY')).toBe('sip:KEY@voice-sip.test');
  });

  it('admits a SIP caller with a matching one-time ticket and names them', async () => {
    const { bridge, send, removed, named, changes } = setup();
    bridge.expectSipJoin('vc_KEY', alice, '1042');
    await send('participant_joined', sipJoin('sip_1042', '1042'));
    expect(removed).toEqual([]);
    expect(named.sip_1042).toBe('Alice');
    expect(changes.at(-1).members).toEqual([{ ...alice, via: 'sip' }]);
    await send('participant_joined', sipJoin('sip_1042_b', '1042'));
    expect(removed).toEqual(['sip_1042_b']);
  });

  it('removes a SIP caller nobody announced', async () => {
    const { send, removed } = setup();
    await send('participant_joined', sipJoin('sip_9999', '9999'));
    expect(removed).toEqual(['sip_9999']);
  });

  it('shows SIP and app users together, without duplicates on failover', async () => {
    const { bridge, send } = setup();
    bridge.expectSipJoin('vc_KEY', alice, '1042');
    await send('participant_joined', sipJoin('sip_1042', '1042'));
    await send('participant_joined', appJoin('u-bob', 'Bob'));
    expect(bridge.membersOf('vc_KEY').map((m) => `${m.displayName}:${m.via}`)).toEqual(['Alice:sip', 'Bob:app']);
    await send('participant_joined', appJoin('u-alice', 'Alice'));
    expect(bridge.membersOf('vc_KEY').map((m) => `${m.displayName}:${m.via}`)).toEqual(['Bob:app', 'Alice:app']);
    await send('participant_left', { identity: 'u-bob' });
    expect(bridge.membersOf('vc_KEY').map((m) => m.displayName)).toEqual(['Alice']);
  });

  it('rejects webhooks with a bad signature', async () => {
    const bridge = new VoiceBridge(() => {});
    expect(await bridge.handleWebhook('{}', 'not-a-jwt')).toBe(false);
  });

  it('issues app tokens limited to microphone audio in one room', async () => {
    const { bridge } = setup();
    const jwt = await bridge.appToken(alice, 'vc_KEY');
    const claims = JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());
    expect(claims.sub).toBe('u-alice');
    expect(claims.video).toMatchObject({ room: 'vc_KEY', roomJoin: true, canPublishData: false, canPublishSources: ['microphone'] });
    expect(claims.exp - claims.nbf).toBeLessThanOrEqual(600);
  });
});
