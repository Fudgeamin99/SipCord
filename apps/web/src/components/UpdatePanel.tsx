import { appVersion, checkForUpdates, installUpdate, isDesktop } from '../lib/updates';
import { useUpdateStatus } from './UpdateBanner';

export function UpdatePanel() {
  const s = useUpdateStatus();
  const text: Record<string, string> = {
    idle: '',
    checking: 'Checking…',
    latest: "You're on the latest version.",
    available: isDesktop() ? 'An update is available. Downloading…' : 'A new version is available.',
    downloading: 'Downloading…',
    ready: 'The update is downloaded.',
  };
  const message = s.state === 'error' ? s.message : s.state === 'unsupported' ? s.reason : text[s.state];
  const canInstall = s.state === 'ready' || (s.state === 'available' && !isDesktop());
  return (
    <section className="stack">
      <h3>About &amp; updates</h3>
      <p className="muted">SipCord {appVersion} · {isDesktop() ? 'Desktop app' : 'Web app'}</p>
      <div className="row">
        <button className="btn" onClick={() => checkForUpdates()} disabled={s.state === 'checking' || s.state === 'downloading'}>
          Check for updates
        </button>
        {canInstall && (
          <button className="primary" onClick={installUpdate}>{isDesktop() ? 'Restart to update' : 'Update now'}</button>
        )}
      </div>
      {message && <p className={s.state === 'error' ? 'error' : 'muted'} role="status">{message}</p>}
    </section>
  );
}
