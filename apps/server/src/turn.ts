import crypto from 'node:crypto';
import type { IceServerConfig } from '@app/shared';
import { config } from './config';

/**
 * Short-lived TURN credentials using coturn's "use-auth-secret" (TURN REST API) scheme.
 * The username is "<expiry>:<userId>", the password an HMAC of it.
 */
export function iceServersFor(userId: string, ttlSec = 6 * 3600): IceServerConfig[] {
  const servers: IceServerConfig[] = [];
  if (config.stunUrls.length) servers.push({ urls: config.stunUrls });
  if (config.turnUrls.length && config.turnSecret) {
    const username = `${Math.floor(Date.now() / 1000) + ttlSec}:${userId}`;
    const credential = crypto.createHmac('sha1', config.turnSecret).update(username).digest('base64');
    servers.push({ urls: config.turnUrls, username, credential });
  }
  return servers;
}
