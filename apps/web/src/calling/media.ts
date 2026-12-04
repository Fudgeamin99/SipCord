import { loadCallSettings } from '../lib/settings';

/** Microphone constraints from the call settings, including the chosen microphone. */
export function micConstraints(): MediaTrackConstraints {
  const s = loadCallSettings();
  return {
    noiseSuppression: s.noiseSuppression,
    echoCancellation: s.echoCancellation,
    autoGainControl: true,
    ...(s.inputDeviceId ? { deviceId: { ideal: s.inputDeviceId } } : {}),
  };
}

export async function getMicrophone(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ audio: micConstraints(), video: false });
  } catch (e) {
    throw new Error('SipCord needs microphone access for calls. Allow it in your browser and try again.');
  }
}

export function stopStream(stream: MediaStream | null | undefined) {
  stream?.getTracks().forEach((t) => t.stop());
}

export function setMuted(stream: MediaStream | null | undefined, muted: boolean) {
  stream?.getAudioTracks().forEach((t) => (t.enabled = !muted));
}

// Every element playing someone else's audio, so deafen and the speaker choice apply to all of them.
const outputs = new Set<HTMLMediaElement>();
let deafened = false;

function applyOutput(el: HTMLMediaElement) {
  el.muted = deafened;
  const sink = loadCallSettings().outputDeviceId;
  const withSink = el as HTMLMediaElement & { setSinkId?: (id: string) => Promise<void> };
  if (withSink.setSinkId) withSink.setSinkId(sink ?? '').catch(() => {});
}

/** Registers an element that plays remote audio (it is forgotten once removed from the page or stopped). */
export function registerOutput(el: HTMLMediaElement) {
  outputs.add(el);
  applyOutput(el);
}

export function setDeafened(on: boolean) {
  deafened = on;
  outputs.forEach(applyOutput);
}

/** Re-applies the chosen speaker to everything playing now. */
export function refreshOutputs() {
  for (const el of outputs) {
    if (!el.isConnected && !el.srcObject) outputs.delete(el);
    else applyOutput(el);
  }
}

/** Plays remote audio. Returns a function that stops it. */
export function playStream(stream: MediaStream): () => void {
  const el = new Audio();
  el.autoplay = true;
  el.srcObject = stream;
  registerOutput(el);
  el.play().catch(() => {
    /* autoplay can be blocked until the user clicks; the call UI is a click, so this is rare */
  });
  return () => {
    el.pause();
    el.srcObject = null;
    outputs.delete(el);
  };
}
