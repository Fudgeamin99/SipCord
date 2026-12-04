import { describe, expect, it } from 'vitest';
import { isGifUrl, toGifs } from './gifs';

describe('GIF results', () => {
  it('reads KLIPY results, skipping ads and non-KLIPY links', () => {
    const body = {
      result: true,
      data: {
        data: [
          { slug: 'happy-cat', title: 'Happy cat', file: { md: { gif: { url: 'https://static.klipy.com/a.gif', width: 220, height: 180 } }, sm: { webp: { url: 'https://static.klipy.com/a.webp' } } } },
          { type: 'ad', file: { md: { gif: { url: 'https://static.klipy.com/ad.gif' } } } },
          { slug: 'evil', file: { md: { gif: { url: 'https://evil.example/x.gif' } } } },
        ],
      },
    };
    expect(toGifs(body)).toEqual([
      { id: 'happy-cat', title: 'Happy cat', url: 'https://static.klipy.com/a.gif', preview: 'https://static.klipy.com/a.webp', width: 220, height: 180 },
    ]);
    expect(toGifs({})).toEqual([]);
  });

  it('only treats https KLIPY links as GIFs', () => {
    expect(isGifUrl('https://static.klipy.com/a.gif')).toBe(true);
    expect(isGifUrl('http://static.klipy.com/a.gif')).toBe(false);
    expect(isGifUrl('https://klipy.com.evil.example/a.gif')).toBe(false);
  });
});
