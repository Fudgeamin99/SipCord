import { useEffect, useState } from 'react';
import type { PublicUser } from '@app/shared';
import { api, getToken, setToken } from './lib/api';
import { Login } from './components/Login';
import { Shell } from './components/Shell';

export function App() {
  const [me, setMe] = useState<PublicUser | null>(null);
  const [isOperator, setIsOperator] = useState(false);
  const [checking, setChecking] = useState(!!getToken());

  useEffect(() => {
    if (!getToken() || me) return;
    api<{ user: PublicUser; isOperator?: boolean }>('/api/me')
      .then((r) => {
        setMe(r.user);
        setIsOperator(!!r.isOperator);
      })
      .catch(() => setToken(null))
      .finally(() => setChecking(false));
  }, [me]);

  if (checking) return <div className="splash">SipCord</div>;
  if (!me) {
    return (
      <Login
        onSignedIn={(token, user) => {
          setToken(token);
          setMe(user);
          api<{ isOperator?: boolean }>('/api/me').then((r) => setIsOperator(!!r.isOperator)).catch(() => {});
        }}
      />
    );
  }
  return (
    <Shell
      me={me}
      isOperator={isOperator}
      onMeChange={setMe}
      onSignOut={() => {
        setToken(null);
        setMe(null);
        setIsOperator(false);
      }}
    />
  );
}
