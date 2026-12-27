import { describe, expect, it } from 'vitest';
import { GenericJsonLdScraper } from '../../src/scrapers/generic-jsonld';
import { elements, jsonLdBlocks, tagAttributes } from '../../src/scrapers/html';

const metas = (html: string) => [...tagAttributes(html, 'meta')].map((m) => Object.fromEntries(m));

describe('html readers', () => {
  it('reads attributes in any order, with either quote and ">" inside values', () => {
    expect(
      metas(`<meta property="og:title" content="Casa > Palermo"><META content='It is "big"' name='description'/>`),
    ).toEqual([
      { property: 'og:title', content: 'Casa > Palermo' },
      { content: 'It is "big"', name: 'description' },
    ]);
  });

  it('keeps reading after a stray or unclosed quote', () => {
    expect(metas(`<meta name="a" content="5""><meta name="b" content="6">`)[1]).toEqual({ name: 'b', content: '6' });
    expect(metas(`<meta name="a" content='x><meta name="b" content="6">`)).toHaveLength(2);
  });

  it('finds JSON-LD whatever the attribute order and skips other scripts', () => {
    const html = `<script>var a</script><script id="x" type='application/ld+json'>{"a":1}</script>`;
    expect([...jsonLdBlocks(html)]).toEqual(['{"a":1}']);
    expect([...elements('<title lang="en">Hi</title >', 'title')][0]?.text).toBe('Hi');
  });

  // Each of these took minutes at this size, with every other job waiting.
  it.each(['<meta ', '<meta "', '<meta a="', "<meta a=' b=\"", '<script ', '<script type="application/ld+json">', '<title>', '<title ', 'a=" '])(
    'reads a hostile page of repeated %j quickly',
    (chunk) => {
      const started = performance.now();
      GenericJsonLdScraper.parseHtml(chunk.repeat(Math.floor(2_000_000 / chunk.length)));
      expect(performance.now() - started).toBeLessThan(3_000);
    },
  );
});
