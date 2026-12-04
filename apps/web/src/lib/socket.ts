import { io, type Socket } from 'socket.io-client';
import type { ClientToServerEvents, ServerToClientEvents } from '@app/shared';
import { apiUrl } from './api';

export type AppSocket = Socket<ServerToClientEvents, ClientToServerEvents>;

export function openSocket(token: string): AppSocket {
  return io(apiUrl() || undefined, { auth: { token }, transports: ['websocket'] });
}
