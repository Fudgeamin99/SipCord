import { loadCallSettings } from '../lib/settings';

export async function getMicrophone(): Promise<MediaStream> {
  const s = loadCallSettings();
  try {
    return await navigator.mediaDevices.getUserMedia({
      audio: { noiseSuppression: s.noiseSuppression, echoCancellation: s.echoCancellation, autoGainControl: true },
      video: false,
    });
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

/** Plays remote audio. Returns a function that stops it. */
export function playStream(stream: MediaStream): () => void {
  const el = new Audio();
  el.autoplay = true;
  el.srcObject = stream;
  el.play().catch(() => {
    /* autoplay can be blocked until the user clicks; the call UI is a click, so this is rare */
  });
  return () => {
    el.pause();
    el.srcObject = null;
  };
}
