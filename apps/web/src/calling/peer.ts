import type { SignalPayload } from '@app/shared';
import { playStream } from './media';

type OutSignal = Pick<SignalPayload, 'description' | 'candidate'>;

/**
 * One WebRTC audio link to another SipCord user. Signaling goes through the
 * SipCord server; media goes peer-to-peer (or through TURN when it must).
 */
export class PeerLink {
  readonly pc: RTCPeerConnection;
  private pending: RTCIceCandidateInit[] = [];
  private stopAudio?: () => void;

  constructor(
    opts: {
      iceServers: RTCIceServer[];
      forceRelay: boolean;
      localStream: MediaStream;
      send: (s: OutSignal) => void;
      onState?: (state: RTCPeerConnectionState) => void;
    },
  ) {
    this.pc = new RTCPeerConnection({
      iceServers: opts.iceServers,
      iceTransportPolicy: opts.forceRelay ? 'relay' : 'all',
    });
    opts.localStream.getTracks().forEach((t) => this.pc.addTrack(t, opts.localStream));
    this.pc.onicecandidate = (e) => e.candidate && opts.send({ candidate: e.candidate.toJSON() });
    this.pc.ontrack = (e) => {
      this.stopAudio?.();
      this.stopAudio = playStream(e.streams[0] ?? new MediaStream([e.track]));
    };
    this.pc.onconnectionstatechange = () => opts.onState?.(this.pc.connectionState);
    this.send = opts.send;
  }

  private send: (s: OutSignal) => void;

  async makeOffer() {
    const offer = await this.pc.createOffer();
    await this.pc.setLocalDescription(offer);
    this.send({ description: this.pc.localDescription!.toJSON() });
  }

  async handle(signal: OutSignal) {
    if (signal.description) {
      await this.pc.setRemoteDescription(signal.description);
      for (const c of this.pending.splice(0)) await this.pc.addIceCandidate(c).catch(() => {});
      if (signal.description.type === 'offer') {
        const answer = await this.pc.createAnswer();
        await this.pc.setLocalDescription(answer);
        this.send({ description: this.pc.localDescription!.toJSON() });
      }
    } else if (signal.candidate) {
      if (this.pc.remoteDescription) await this.pc.addIceCandidate(signal.candidate).catch(() => {});
      else this.pending.push(signal.candidate);
    }
  }

  close() {
    this.stopAudio?.();
    this.pc.close();
  }
}
