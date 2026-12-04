/** GIF links shown as pictures in chat: https links on KLIPY's media hosts only. */
export function isGifUrl(url: string): boolean {
  if (!/^https:\/\/\S+$/.test(url)) return false;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && (u.hostname === 'klipy.com' || u.hostname.endsWith('.klipy.com'));
  } catch {
    return false;
  }
}
