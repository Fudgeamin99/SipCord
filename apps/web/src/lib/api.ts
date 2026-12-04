const SERVER_KEY = 'sipcord.server';

/** True in the desktop app, which has no address of its own and must be told which server to use. */
export const needsServerAddress = () => Boolean((window as any).sipcord);

/** Turns "chat.example.com" into "https://chat.example.com". Returns null for anything that isn't a web address. */
export function normalizeServerAddress(input: string): string | null {
  const raw = input.trim().replace(/\/+$/, '');
  if (!raw) return null;
  const withScheme = /^[a-z]+:\/\//i.test(raw) ? raw : `https://${raw}`;
  try {
    const u = new URL(withScheme);
    const local = u.hostname === 'localhost' || u.hostname === '127.0.0.1';
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
    if (u.username || u.password || (u.pathname !== '/' && u.pathname !== '')) return null;
    return u.origin;
  } catch {
    return null;
  }
}

export const getServerAddress = (): string | null => localStorage.getItem(SERVER_KEY);
export const setServerAddress = (origin: string) => localStorage.setItem(SERVER_KEY, origin);

/** Where the API lives. On the web it's the same site; the desktop app uses the address the user entered. */
export function apiUrl(): string {
  if (needsServerAddress()) return getServerAddress() ?? (window as any).sipcord.apiUrl ?? 'http://localhost:4000';
  return import.meta.env.VITE_API_URL ?? 'http://localhost:4000';
}

const TOKEN_KEY = 'sipcord.token';
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export async function api<T = any>(path: string, opts: { method?: string; body?: unknown } = {}): Promise<T> {
  const token = getToken();
  let res: Response;
  try {
    res = await fetch(apiUrl() + path, {
      method: opts.method ?? (opts.body !== undefined ? 'POST' : 'GET'),
      headers: {
        ...(opts.body !== undefined ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch {
    throw new ApiError('Cannot reach the SipCord server.', 0);
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(data.error ?? `Request failed (${res.status}).`, res.status);
  return data as T;
}
