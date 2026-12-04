import type { ProvisionRequest, ProvisionSignal, SipLoginPayload } from '@app/shared';
import type { AppSocket } from '../lib/socket';
import { isSecureSipServer, loadCallSettings, saveAssigned, wipeAssigned } from '../lib/settings';
import type { CallController } from './controller';

/*
 * Admin-assigned SIP logins, sent app-to-app.
 *
 * The SipCord server checks that the sender is an admin of the server and that the
 * receiver is a member, then only passes WebRTC signaling (offer/answer/ICE) between
 * the two apps. The SIP details go over a WebRTC data channel, which is always
 * encrypted end to end (DTLS). If a TURN relay is used it only sees encrypted bytes.
 */

const CHANNEL_LABEL = 'sipcord-sip-login';
const TIMEOUT_MS = 45_000;

function peer(iceServers: RTCIceServer[]) {
  return new RTCPeerConnection({ iceServers, iceTransportPolicy: loadCallSettings().forceRelay ? 'relay' : 'all' });
}

/** Wires a peer connection to the server's provisioning signaling for one transfer. */
function wire(socket: AppSocket, pc: RTCPeerConnection, provisionId: string, onAbort: () => void) {
  const pending: RTCIceCandidateInit[] = [];
  pc.onicecandidate = (e) => e.candidate && socket.emit('prov:signal', { provisionId, candidate: e.candidate.toJSON() });
  const onSignal = async (s: ProvisionSignal) => {
    if (s.provisionId !== provisionId) return;
    try {
      if (s.description) {
        await pc.setRemoteDescription(s.description);
        for (const c of pending.splice(0)) await pc.addIceCandidate(c).catch(() => {});
        if (s.description.type === 'offer') {
          await pc.setLocalDescription(await pc.createAnswer());
          socket.emit('prov:signal', { provisionId, description: pc.localDescription!.toJSON() });
        }
      } else if (s.candidate) {
        if (pc.remoteDescription) await pc.addIceCandidate(s.candidate).catch(() => {});
        else pending.push(s.candidate);
      }
    } catch {
      onAbort();
    }
  };
  const onCancelled = ({ provisionId: id }: { provisionId: string }) => id === provisionId && onAbort();
  socket.on('prov:signal', onSignal);
  socket.on('prov:cancelled', onCancelled);
  return () => {
    socket.off('prov:signal', onSignal);
    socket.off('prov:cancelled', onCancelled);
  };
}

/** Admin side: sends a SIP login straight to a member's app. Nothing is kept afterwards. */
export async function sendSipLogin(opts: {
  socket: AppSocket;
  iceServers: RTCIceServer[];
  serverId: string;
  to: string;
  account: SipLoginPayload['account'];
  onStage?: (stage: string) => void;
}): Promise<void> {
  const { socket, serverId, to, account } = opts;
  const start = await socket.emitWithAck('prov:start', { serverId, to });
  if (!start.ok || !start.provisionId) throw new Error(start.error ?? 'Could not start the transfer.');
  const provisionId = start.provisionId;
  opts.onStage?.('Connecting to their app…');

  const pc = peer(opts.iceServers);
  let unwire = () => {};
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Their app did not respond. Make sure they are online and try again.')), TIMEOUT_MS);
      const fail = (msg: string) => {
        clearTimeout(timer);
        reject(new Error(msg));
      };
      unwire = wire(socket, pc, provisionId, () => fail('The transfer was cancelled.'));
      const dc = pc.createDataChannel(CHANNEL_LABEL, { ordered: true });
      dc.onopen = () => {
        opts.onStage?.('Sending (encrypted, app to app)…');
        const payload: SipLoginPayload = { type: 'sip-login', serverId, account };
        dc.send(JSON.stringify(payload));
      };
      dc.onmessage = (e) => {
        try {
          const msg = JSON.parse(String(e.data));
          if (msg.type === 'saved') {
            clearTimeout(timer);
            resolve();
          } else if (msg.type === 'rejected') fail(msg.reason ?? 'Their app rejected the login.');
        } catch {}
      };
      pc.createOffer()
        .then((o) => pc.setLocalDescription(o))
        .then(() => socket.emit('prov:signal', { provisionId, description: pc.localDescription!.toJSON() }))
        .catch(() => fail('Could not set up the encrypted connection.'));
    });
  } finally {
    unwire();
    socket.emit('prov:finish', { provisionId });
    pc.close();
  }
}

function validate(p: unknown, serverId: string): SipLoginPayload['account'] | string {
  const m = p as SipLoginPayload;
  if (!m || m.type !== 'sip-login' || m.serverId !== serverId || typeof m.account !== 'object') return 'Unexpected message.';
  const a = m.account;
  const str = (v: unknown, max: number) => typeof v === 'string' && v.length <= max;
  if (!str(a.wsServer, 300) || !str(a.sipUri, 200) || !str(a.authUser, 100) || !str(a.password, 200) || !str(a.displayName, 80)) {
    return 'The login details are incomplete.';
  }
  if (!isSecureSipServer(a.wsServer)) return 'The SIP server must use wss://.';
  if (!/^sips?:[^@\s]+@[^\s]+$/i.test(a.sipUri)) return 'The SIP address is not valid.';
  return { wsServer: a.wsServer, sipUri: a.sipUri, authUser: a.authUser, password: a.password, displayName: a.displayName };
}

/** Member side: receives logins from admins, and deletes them when told to. */
export function attachProvisionReceiver(socket: AppSocket, calls: CallController, iceServers: () => RTCIceServer[]) {
  const onRequest = (r: ProvisionRequest) => {
    const pc = peer(iceServers());
    let done = false;
    const close = () => {
      if (done) return;
      done = true;
      unwire();
      clearTimeout(timer);
      setTimeout(() => pc.close(), 500); // let the last message flush
    };
    const unwire = wire(socket, pc, r.provisionId, close);
    const timer = setTimeout(close, TIMEOUT_MS);
    pc.ondatachannel = (e) => {
      const dc = e.channel;
      if (dc.label !== CHANNEL_LABEL) return dc.close();
      dc.onmessage = async (msg) => {
        let parsed: unknown;
        try {
          parsed = JSON.parse(String(msg.data));
        } catch {
          parsed = null;
        }
        const result = validate(parsed, r.serverId);
        if (typeof result === 'string') {
          dc.send(JSON.stringify({ type: 'rejected', reason: result }));
          return close();
        }
        await saveAssigned(r.serverId, {
          ...result,
          serverName: r.serverName,
          assignedBy: r.from.displayName,
          assignedAt: new Date().toISOString(),
        });
        dc.send(JSON.stringify({ type: 'saved' }));
        close();
        await calls.connectAssignedSip(r.serverId);
        calls.notify(`${r.from.displayName} (admin of ${r.serverName}) gave you a SIP login. It's used for ${r.serverName}'s voice channels.`);
      };
    };
  };

  const onWipe = async ({ serverId }: { serverId: string }) => {
    wipeAssigned(serverId);
    await calls.connectAssignedSip(serverId);
    socket.emit('prov:wiped', { serverId });
    calls.notify('A server admin removed the SIP login they gave you. It has been deleted from this device.');
  };

  socket.on('prov:request', onRequest);
  socket.on('prov:wipe', onWipe);
  return () => {
    socket.off('prov:request', onRequest);
    socket.off('prov:wipe', onWipe);
  };
}
