import { useEffect, useState } from 'react';
import { getUpdateStatus, installUpdate, isDesktop, onUpdateStatus, startAutoUpdateChecks, type UpdateStatus } from '../lib/updates';

export function useUpdateStatus() {
  const [s, setS] = useState<UpdateStatus>(getUpdateStatus());
  useEffect(() => {
    const off = onUpdateStatus(setS);
    return () => {
      off();
    };
  }, []);
  return s;
}

/** A bar at the top of the app when a new version is available. */
export function UpdateBanner() {
  const s = useUpdateStatus();
  useEffect(() => startAutoUpdateChecks(), []);
  if (s.state === 'available' && !isDesktop()) {
    return (
      <div className="banner update" role="status">
        A new version of SipCord{s.version ? ` (${s.version})` : ''} is ready.
        <button className="primary small-btn" onClick={installUpdate}>Update now</button>
      </div>
    );
  }
  if (s.state === 'downloading') return <div className="banner update" role="status">Downloading update… {Math.round(s.percent)}%</div>;
  if (s.state === 'ready') {
    return (
      <div className="banner update" role="status">
        SipCord {s.version ?? ''} has downloaded.
        <button className="primary small-btn" onClick={installUpdate}>Restart to update</button>
      </div>
    );
  }
  return null;
}
