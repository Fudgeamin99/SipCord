/**
 * "Check for updates" for every SipCord app.
 *
 * - Desktop: asks the Electron shell, which downloads new releases from GitHub
 *   (electron-updater) and can restart into them.
 * - Web: compares this build's id with /version.json on the server; a newer
 *   deployment means a reload picks up the new version.
 */
export type UpdateStatus =
  | { state: 'idle' }
  | { state: 'checking' }
  | { state: 'latest' }
  | { state: 'available'; version?: string }
  | { state: 'downloading'; percent: number }
  | { state: 'ready'; version?: string }
  | { state: 'unsupported'; reason: string }
  | { state: 'error'; message: string };

interface DesktopUpdates {
  check(): Promise<void>;
  install(): void;
  onStatus(fn: (s: UpdateStatus) => void): () => void;
}
const desktop = (): DesktopUpdates | undefined => (window as any).sipcord?.updates;

export const appVersion = __APP_VERSION__;
export const isDesktop = () => !!desktop();

let status: UpdateStatus = { state: 'idle' };
const listeners = new Set<(s: UpdateStatus) => void>();
function set(s: UpdateStatus) {
  status = s;
  listeners.forEach((l) => l(s));
}
export const getUpdateStatus = () => status;
export function onUpdateStatus(fn: (s: UpdateStatus) => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

let desktopWired = false;
function wireDesktop() {
  const d = desktop();
  if (d && !desktopWired) {
    desktopWired = true;
    d.onStatus(set);
  }
  return d;
}

export async function checkForUpdates(): Promise<UpdateStatus> {
  const d = wireDesktop();
  if (d) {
    set({ state: 'checking' });
    await d.check().catch((e) => set({ state: 'error', message: String(e?.message ?? e) }));
    return status;
  }
  if (import.meta.env.DEV) {
    set({ state: 'unsupported', reason: 'Update checks run in built versions, not in development mode.' });
    return status;
  }
  set({ state: 'checking' });
  try {
    const res = await fetch(`./version.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const latest = (await res.json()) as { version: string; build: string };
    set(latest.build && latest.build !== __APP_BUILD__ ? { state: 'available', version: latest.version } : { state: 'latest' });
  } catch {
    set({ state: 'error', message: 'Could not reach the SipCord server to check for updates.' });
  }
  return status;
}

/** Applies a found update: reload on web, restart on desktop. */
export function installUpdate() {
  const d = desktop();
  if (d) d.install();
  else location.reload();
}

/** Checks quietly now, every 30 minutes, and when the window regains focus. */
export function startAutoUpdateChecks() {
  if (import.meta.env.DEV && !desktop()) return () => {};
  let last = 0;
  const quiet = () => {
    if (Date.now() - last < 60_000) return;
    last = Date.now();
    void checkForUpdates();
  };
  quiet();
  const t = setInterval(quiet, 30 * 60_000);
  window.addEventListener('focus', quiet);
  return () => {
    clearInterval(t);
    window.removeEventListener('focus', quiet);
  };
}
