import { useState, type FormEvent } from 'react';
import type { ServerDetail, ServerMember } from '@app/shared';
import { sendSipLogin } from '../calling/provision';
import { isSecureSipServer } from '../lib/settings';
import type { AppData } from './Shell';
import { Modal } from './Modal';

const empty = { wsServer: '', sipUri: '', authUser: '', password: '', displayName: '' };

export function MemberAdminModal(props: {
  data: AppData;
  server: ServerDetail;
  member: ServerMember;
  myRole: ServerMember['role'];
  online: boolean;
  onClose: () => void;
  onRole: (role: 'admin' | 'member') => Promise<void>;
}) {
  const { member, server, data } = props;
  const [form, setForm] = useState(empty);
  const [stage, setStage] = useState('');
  const [result, setResult] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const upd = (p: Partial<typeof empty>) => setForm((f) => ({ ...f, ...p }));

  async function send(e: FormEvent) {
    e.preventDefault();
    setError('');
    setResult('');
    if (!isSecureSipServer(form.wsServer)) return setError('Use a secure server address starting with wss://');
    setBusy(true);
    try {
      await sendSipLogin({ socket: data.socket, iceServers: data.calls.ice, serverId: server.id, to: member.id, account: form, onStage: setStage });
      setResult(`Sent. ${member.displayName}'s app saved the login. Nothing was kept on your device or the SipCord server.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setForm(empty); // don't keep the details around in this app either
      setStage('');
      setBusy(false);
    }
  }

  async function remove() {
    setError('');
    setResult('');
    const r = await data.socket.emitWithAck('prov:revoke', { serverId: server.id, to: member.id });
    setConfirmRemove(false);
    if (!r.ok) return setError(r.error ?? 'Could not remove the login.');
    setResult(
      r.delivered
        ? `${member.displayName}'s app has been told to delete the login.`
        : `${member.displayName} is offline. Their app will delete the login as soon as they next sign in.`,
    );
  }

  async function role(r: 'admin' | 'member') {
    setError('');
    try {
      await props.onRole(r);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal title={`Manage ${member.displayName}`} onClose={props.onClose} wide>
      {props.myRole === 'owner' && member.role !== 'owner' && (
        <section className="stack">
          <h3>Role</h3>
          <div className="row">
            <span className="muted">{member.role === 'admin' ? 'Admin: can assign and remove SIP logins.' : 'Member.'}</span>
            {member.role === 'admin' ? (
              <button className="btn" onClick={() => role('member')}>Remove admin</button>
            ) : (
              <button className="btn" onClick={() => role('admin')}>Make admin</button>
            )}
          </div>
        </section>
      )}

      <form className="stack" onSubmit={send}>
        <h3>Assign or renew a SIP login</h3>
        <p className="muted">
          These details go straight from your app to {member.displayName}'s app over an encrypted peer-to-peer connection.
          The SipCord server never sees or stores them, and they aren't saved on your device. {member.displayName} won't be able to see the password.
          Sending again replaces any login you gave them before.
        </p>
        {!props.online && <div className="banner warn">{member.displayName} is offline. They need to be online to receive a login.</div>}
        <fieldset className="grid2" disabled={busy || !props.online}>
          <label>WebSocket server<input value={form.wsServer} onChange={(e) => upd({ wsServer: e.target.value })} placeholder="wss://pbx.example.com:8089/ws" required /></label>
          <label>SIP address<input value={form.sipUri} onChange={(e) => upd({ sipUri: e.target.value })} placeholder="sip:1042@pbx.example.com" required pattern="sips?:[^@\s]+@\S+" /></label>
          <label>Auth username <small className="muted">(optional)</small><input value={form.authUser} onChange={(e) => upd({ authUser: e.target.value })} autoComplete="off" /></label>
          <label>Password<input type="password" value={form.password} onChange={(e) => upd({ password: e.target.value })} autoComplete="new-password" required /></label>
          <label>Caller name <small className="muted">(optional)</small><input value={form.displayName} onChange={(e) => upd({ displayName: e.target.value })} placeholder={member.displayName} /></label>
        </fieldset>
        <div className="row">
          <button className="primary" disabled={busy || !props.online}>{busy ? stage || 'Sending…' : `Send to ${member.displayName}`}</button>
        </div>
      </form>

      <section className="stack">
        <h3>Remove their SIP login</h3>
        {!confirmRemove ? (
          <div className="row"><button className="btn danger-text" onClick={() => setConfirmRemove(true)}>Remove SIP login…</button></div>
        ) : (
          <div className="banner warn stack">
            <span>
              {member.displayName}'s app will delete the login it got from this server's admins. If they're offline, it's deleted when they next sign in.
              <strong> For a guaranteed cut-off, also change or disable this login on your PBX/SBC.</strong> A tampered app could ignore the delete.
            </span>
            <div className="row">
              <button className="round danger" onClick={remove}>Remove login</button>
              <button className="btn" onClick={() => setConfirmRemove(false)}>Cancel</button>
            </div>
          </div>
        )}
      </section>

      {result && <p className="ok" role="status">{result}</p>}
      {error && <p className="error" role="alert">{error}</p>}
    </Modal>
  );
}
