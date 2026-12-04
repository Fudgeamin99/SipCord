import type { PublicUser } from '@app/shared';
import { initials } from './ServerRail';

const hue = (id: string) => [...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 360, 7);

export function Avatar({ user, size = 36, online }: { user: PublicUser; size?: number; online?: boolean }) {
  return (
    <span className="avatar" style={{ width: size, height: size, fontSize: size * 0.4, background: `hsl(${hue(user.id)} 30% 32%)` }} aria-hidden="true">
      {initials(user.displayName)}
      {online !== undefined && <span className={`dot ${online ? 'on' : ''}`} />}
    </span>
  );
}
