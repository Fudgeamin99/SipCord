import { useEffect, useState } from 'react';
import type { PublicUser } from '@app/shared';
import { api, getToken, setToken } from './lib/api';
import { Login } from './components/Login';
import { Shell } from './components/Shell';

export function App() {
  const [me, setMe] = useState<PublicUser | null>(null);
  const [checking, setChecking] = useState(!!getToken());

  useEffect(() => {
    if (!getToken()) return;
    api<{ user: PublicUser }>('/api/me')
      .then((r) => setMe(r.user))
      .catch(() => setToken(null))
      .finally(() => setChecking(false));
  }, []);

  if (checking) return <div className="splash">SipCord</div>;
  if (!me) {
    return (
      <Login
        onSignedIn={(token, user) => {
          setToken(token);
          setMe(user);
        }}
      />
    );
  }
  return (
    <Shell
      me={me}
      onMeChange={setMe}
      onSignOut={() => {
        setToken(null);
        setMe(null);
      }}
    />
  );
}
