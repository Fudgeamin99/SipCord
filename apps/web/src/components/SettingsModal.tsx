import { useEffect, useState, type FormEvent } from 'react';
import type { PublicUser, RoutingPreference } from '@app/shared';
import { api } from '../lib/api';
import { defaultSip, isSecureSipServer, listAssigned, wipeAssigned, loadCallSettings, loadSip, saveCallSettings, saveSip, type CallSettings, type SipAccount } from '../lib/settings';
import type { SipStatus } from '../calling/sip';
import type { AppData } from './Shell';
import { Modal } from './Modal';
import { UpdatePanel } from './UpdatePanel';
import { sipLabel } from './UserPanel';

const ROUTES: { value: RoutingPreference; title: string; body: string }[] = [
  { value: 'sip-first', title: 'SIP first, direct as backup (recommended)', body: 'Calls use your SIP account when you and the other person both have one. Otherwise they connect directly in the app.' },
  { value: 'sip-only', title: 'SIP only', body: 'Every call goes through your SIP account. Calls fail if it is not registered.' },
  { value: 'direct-only', title: 'Direct only', body: 'Skip SIP. Calls go directly between SipCord users.' },
];

export function SettingsModal(props: { data: AppData; sip: SipStatus; assignedSip: Record<string, SipStatus>; onClose: () => void; onMeChange: (u: PublicUser) => void; onSignOut: () => void }) {
  const { me, calls } = props.data;
  const [tab, setTab] = useState<'calling' | 'profile' | 'updates'>('calling');
  const [sip, setSip] = useState<SipAccount>(defaultSip);
  useEffect(() => {
    loadSip().then(setSip);
  }, []);
  const [cs, setCs] = useState<CallSettings>(loadCallSettings());
  const [displayName, setDisplayName] = useState(me.displayName);
  const [msg, setMsg] = useState('');
  const [error, setError] = useState('');
  const status = sipLabel(props.sip);

  const upd = (p: Partial<SipAccount>) => setSip((s) => ({ ...s, ...p }));
  const updCs = (p: Partial<CallSettings>) => {
    const next = { ...cs, ...p };
    setCs(next);
    saveCallSettings(next);
  };

  async function saveSipAccount(e: FormEvent) {
    e.preventDefault();
    setError('');
    setMsg('');
    if (sip.enabled && !isSecureSipServer(sip.wsServer)) {
      setError('Use a secure server address starting with wss:// so your SIP login is encrypted.');
      return;
    }
    await saveSip(sip);
    try {
      const publicSipUri = sip.enabled && sip.publishOnProfile ? sip.sipUri.trim() : '';
      const r = await api<{ user: PublicUser }>('/api/me', { method: 'PATCH', body: { publicSipUri } });
      props.onMeChange(r.user);
      await calls.connectSip(sip);
      setMsg(sip.enabled ? 'Saved. Connecting to your SIP server…' : 'Saved. SIP is turned off.');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function saveProfile(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ user: PublicUser }>('/api/me', { method: 'PATCH', body: { displayName } });
      props.onMeChange(r.user);
      setMsg('Profile saved.');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal title="Settings" onClose={props.onClose} wide>
      <div className="settings">
        <nav className="settings-nav" aria-label="Settings sections">
          <button className={tab === 'calling' ? 'active' : ''} onClick={() => setTab('calling')}>Voice &amp; calling</button>
          <button className={tab === 'profile' ? 'active' : ''} onClick={() => setTab('profile')}>Profile</button>
          <button className={tab === 'updates' ? 'active' : ''} onClick={() => setTab('updates')}>About &amp; updates</button>
          <button className="danger-text" onClick={props.onSignOut}>Sign out</button>
        </nav>
        <div className="settings-body">
          {tab === 'calling' ? (
            <>
              <form onSubmit={saveSipAccount} className="stack">
                <h3>Your SIP account</h3>
                <p className="muted">
                  Register with any SBC or PBX that accepts SIP over secure WebSocket (WSS), such as Asterisk, FreeSWITCH, Kamailio or a hosted provider.
                  Your password is encrypted and stays on this device. The SipCord server never sees it.
                </p>
                <div className="status-line">Status: <span className={status.cls}>● {status.text}</span>{props.sip.state === 'error' && <span className="muted"> · {props.sip.message}</span>}</div>
                <label className="check"><input type="checkbox" checked={sip.enabled} onChange={(e) => upd({ enabled: e.target.checked })} /> Use my SIP account</label>
                <fieldset disabled={!sip.enabled} className="grid2">
                  <label>WebSocket server<input value={sip.wsServer} onChange={(e) => upd({ wsServer: e.target.value })} placeholder="wss://sbc.example.com:7443" required={sip.enabled} /></label>
                  <label>SIP address<input value={sip.sipUri} onChange={(e) => upd({ sipUri: e.target.value })} placeholder="sip:1042@sbc.example.com" required={sip.enabled} /></label>
                  <label>Auth username <small className="muted">(optional)</small><input value={sip.authUser} onChange={(e) => upd({ authUser: e.target.value })} placeholder="Defaults to the user part" autoComplete="off" /></label>
                  <label>Password<input type="password" value={sip.password} onChange={(e) => upd({ password: e.target.value })} autoComplete="new-password" /></label>
                  <label>Caller name <small className="muted">(optional)</small><input value={sip.displayName} onChange={(e) => upd({ displayName: e.target.value })} placeholder={me.displayName} /></label>
                  <label className="check"><input type="checkbox" checked={sip.publishOnProfile} onChange={(e) => upd({ publishOnProfile: e.target.checked })} /> Show my SIP address on my profile so SipCord users can call it</label>
                </fieldset>
                <div className="row"><button className="primary">Save and connect</button>{msg && <span className="ok">{msg}</span>}</div>
                {error && <p className="error" role="alert">{error}</p>}
              </form>

              <AssignedLogins data={props.data} statuses={props.assignedSip} />

              <section className="stack">
                <h3>How calls connect</h3>
                {ROUTES.map((r) => (
                  <label key={r.value} className="radio block">
                    <input type="radio" name="route" checked={cs.routing === r.value} onChange={() => updCs({ routing: r.value })} />
                    <span><strong>{r.title}</strong><br /><span className="muted">{r.body}</span></span>
                  </label>
                ))}
                <label className="check"><input type="checkbox" checked={cs.forceRelay} onChange={(e) => updCs({ forceRelay: e.target.checked })} /> Always relay direct calls through the TURN server (hides your IP address)</label>
              </section>

              <section className="stack">
                <h3>Audio</h3>
                <label className="check"><input type="checkbox" checked={cs.noiseSuppression} onChange={(e) => updCs({ noiseSuppression: e.target.checked })} /> Noise suppression</label>
                <label className="check"><input type="checkbox" checked={cs.echoCancellation} onChange={(e) => updCs({ echoCancellation: e.target.checked })} /> Echo cancellation</label>
              </section>
            </>
          ) : tab === 'updates' ? (
            <UpdatePanel />
          ) : (
            <form onSubmit={saveProfile} className="stack">
              <h3>Profile</h3>
              <label>Display name<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} required /></label>
              <p className="muted">Public SIP address: {me.publicSipUri ?? 'none'}</p>
              <div className="row"><button className="primary">Save</button>{msg && <span className="ok">{msg}</span>}</div>
              {error && <p className="error" role="alert">{error}</p>}
            </form>
          )}
        </div>
      </div>
    </Modal>
  );
}

function AssignedLogins({ data, statuses }: { data: AppData; statuses: Record<string, SipStatus> }) {
  const [list, setList] = useState(listAssigned());
  const entries = Object.entries(list);
  if (!entries.length) return null;
  return (
    <section className="stack">
      <h3>SIP logins from server admins</h3>
      <p className="muted">Used for that server's voice channels. Stored encrypted on this device only. The password is never shown.</p>
      {entries.map(([serverId, a]) => {
        const st = sipLabel(statuses[serverId] ?? { state: 'off' });
        return (
          <div key={serverId} className="card row">
            <div style={{ flex: 1, minWidth: 0 }}>
              <strong>{a.serverName}</strong> · {a.sipUri}
              <br />
              <small className="muted">From {a.assignedBy} · password hidden · </small>
              <small className={st.cls}>● {st.text}</small>
            </div>
            <button
              className="btn"
              onClick={async () => {
                wipeAssigned(serverId);
                await data.calls.connectAssignedSip(serverId);
                setList(listAssigned());
              }}
            >
              Remove from this device
            </button>
          </div>
        );
      })}
    </section>
  );
}
