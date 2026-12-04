import { isGifUrl, type Gif } from '@app/shared';

export { isGifUrl };
import { config } from './config';

/**
 * GIF search through KLIPY (Google's Tenor API closed to other apps on 30 June 2026).
 * Searches go through this server so the API key stays here and people's IP addresses
 * aren't sent to the GIF service with what they searched for.
 */
const BASE = 'https://api.klipy.com/api/v1';

type Size = { url?: string; width?: number; height?: number };
type Item = { id?: number | string; slug?: string; title?: string; type?: string; file?: Record<string, Record<string, Size> | undefined> };

const pick = (file: Item['file'], sizes: string[], formats: string[]): Size | undefined => {
  for (const s of sizes) for (const f of formats) {
    const v = file?.[s]?.[f];
    if (v?.url && isGifUrl(v.url)) return v;
  }
  return undefined;
};

export function toGifs(body: unknown): Gif[] {
  const list = (body as { data?: { data?: Item[] } })?.data?.data;
  if (!Array.isArray(list)) return [];
  const out: Gif[] = [];
  for (const it of list) {
    if (it.type === 'ad' || !it.file) continue;
    const full = pick(it.file, ['md', 'hd', 'sm'], ['gif']);
    const prev = pick(it.file, ['sm', 'xs', 'md'], ['webp', 'gif']) ?? full;
    if (!full || !prev) continue;
    out.push({
      id: String(it.slug ?? it.id ?? full.url),
      title: String(it.title ?? '').slice(0, 120),
      url: full.url!,
      preview: prev.url!,
      width: Number(full.width) || 200,
      height: Number(full.height) || 200,
    });
  }
  return out;
}

export async function searchGifs(q: string, page = 1): Promise<{ gifs: Gif[]; next: boolean }> {
  const key = encodeURIComponent(config.gifApiKey);
  const params = new URLSearchParams({ per_page: '24', page: String(Math.max(1, Math.min(50, page))), rating: 'pg-13' });
  const query = q.trim().slice(0, 100);
  if (query) params.set('q', query);
  const url = `${BASE}/${key}/gifs/${query ? 'search' : 'trending'}?${params}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(8000) });
  if (!r.ok) throw new Error(`GIF search failed (${r.status})`);
  const body = (await r.json()) as { data?: { has_next?: boolean } };
  return { gifs: toGifs(body), next: !!body?.data?.has_next };
}
