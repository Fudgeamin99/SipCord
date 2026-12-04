import { useState, type FormEvent } from 'react';
import type { PublicUser } from '@app/shared';
import { api, getServerAddress, needsServerAddress, normalizeServerAddress, setServerAddress } from '../lib/api';
import { Logo } from './icons';
import { UpdateBanner } from './UpdateBanner';

export function Login({ onSignedIn }: { onSignedIn: (token: string, user: PublicUser) => void }) {
  const [mode, setMode] = useState<'in' | 'up'>('in');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const askServer = needsServerAddress();
  const [server, setServer] = useState(() => getServerAddress()?.replace(/^https:\/\//, '') ?? '');

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError('');
    if (askServer) {
      const origin = normalizeServerAddress(server);
      if (!origin) {
        setError('Enter your SipCord server address, for example chat.example.com.');
        setBusy(false);
        return;
      }
      setServerAddress(origin);
    }
    try {
      const r = await api<{ token: string; user: PublicUser }>(
        mode === 'in' ? '/api/auth/login' : '/api/auth/register',
        { body: mode === 'in' ? { email, password } : { email, password, displayName } },
      );
      onSignedIn(r.token, r.user);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth-page">
      <form className="auth-card" onSubmit={submit}>
        <Logo size={48} />
        <h1>{mode === 'in' ? 'Welcome back' : 'Create your account'}</h1>
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={mode === 'in'} onClick={() => setMode('in')}>Sign in</button>
          <button type="button" role="tab" aria-selected={mode === 'up'} onClick={() => setMode('up')}>Create account</button>
        </div>
        {askServer && (
          <label>
            Server address
            <input value={server} onChange={(e) => setServer(e.target.value)} required placeholder="chat.example.com"
              autoComplete="url" spellCheck={false} />
          </label>
        )}
        {mode === 'up' && (
          <label>Display name<input value={displayName} onChange={(e) => setDisplayName(e.target.value)} required maxLength={40} /></label>
        )}
        <label>Email<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} required autoComplete="email" /></label>
        <label>
          Password
          <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} required minLength={8}
            autoComplete={mode === 'in' ? 'current-password' : 'new-password'} />
        </label>
        {error && <p className="error" role="alert">{error}</p>}
        <button className="primary" disabled={busy}>{busy ? 'Please wait…' : mode === 'in' ? 'Sign in' : 'Create account'}</button>
        <UpdateBanner />
        {mode === 'up' && (
          <p className="hint">You can add your own SIP account later in Settings to call phone numbers and extensions.</p>
        )}
      </form>
    </div>
  );
}
