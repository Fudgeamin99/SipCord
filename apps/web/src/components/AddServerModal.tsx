import { useState, type FormEvent } from 'react';
import type { ServerDetail } from '@app/shared';
import { api } from '../lib/api';
import { Modal } from './Modal';

export function AddServerModal({ onClose, onDone }: { onClose: () => void; onDone: (s: ServerDetail) => void }) {
  const [name, setName] = useState('');
  const [template, setTemplate] = useState<'friends' | 'team' | 'empty'>('friends');
  const [code, setCode] = useState('');
  const [error, setError] = useState('');

  async function create(e: FormEvent) {
    e.preventDefault();
    try {
      const r = await api<{ server: ServerDetail }>('/api/servers', { body: { name, template } });
      onDone(r.server);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function join(e: FormEvent) {
    e.preventDefault();
    const c = code.trim().split(/[/#]/).pop() ?? '';
    try {
      const r = await api<{ server: ServerDetail }>(`/api/invites/${encodeURIComponent(c)}/join`, { body: {} });
      onDone(r.server);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  return (
    <Modal title="Add a server" onClose={onClose} wide>
      <div className="two-col">
        <form onSubmit={create} className="card">
          <h3>Create a server</h3>
          <label>Server name<input value={name} onChange={(e) => setName(e.target.value)} required maxLength={60} placeholder="My server" /></label>
          <fieldset>
            <legend>Start with</legend>
            <label className="radio"><input type="radio" checked={template === 'friends'} onChange={() => setTemplate('friends')} /> Friends: #general and a Lounge voice channel</label>
            <label className="radio"><input type="radio" checked={template === 'team'} onChange={() => setTemplate('team')} /> Team: #announcements, #general, two voice rooms</label>
            <label className="radio"><input type="radio" checked={template === 'empty'} onChange={() => setTemplate('empty')} /> Empty: just #general</label>
          </fieldset>
          <button className="primary">Create server</button>
        </form>
        <form onSubmit={join} className="card">
          <h3>Join a server</h3>
          <label>Invite code or link<input value={code} onChange={(e) => setCode(e.target.value)} required placeholder="a8Kd2xQ" /></label>
          <p className="muted">Ask someone in the server for its invite code. It's shown at the top of their channel list.</p>
          <button className="btn">Join server</button>
        </form>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </Modal>
  );
}
