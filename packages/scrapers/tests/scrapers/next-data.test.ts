import { describe, it, expect } from 'vitest';
import { extractNextData, findNodeByShape } from '../../src/scrapers/next-data';

const page = (json: string) =>
  `<html><body><script id="__NEXT_DATA__" type="application/json">${json}</script></body></html>`;

describe('extractNextData', () => {
  it('parses the __NEXT_DATA__ payload', () => {
    expect(extractNextData(page('{"props":{"a":1}}'))).toEqual({ props: { a: 1 } });
  });

  it('returns null when absent or malformed rather than throwing', () => {
    expect(extractNextData('<html></html>')).toBeNull();
    expect(extractNextData(page('{not json'))).toBeNull();
  });
});

describe('findNodeByShape', () => {
  const data = {
    props: {
      pageProps: {
        unrelated: { price: 1 },
        deeply: { nested: { listing: { pricingInfos: [{ price: '9' }], address: {} } } },
      },
    },
  };

  it('finds the first node matching the predicate at any depth', () => {
    const node = findNodeByShape(data, (o) => Array.isArray(o.pricingInfos));
    expect(node).not.toBeNull();
    expect((node!.pricingInfos as unknown[]).length).toBe(1);
  });

  it('walks into arrays', () => {
    const found = findNodeByShape({ list: [{ a: 1 }, { marker: true }] }, (o) => o.marker === true);
    expect(found).toEqual({ marker: true });
  });

  it('returns null when nothing matches and survives a cyclic object', () => {
    const cyclic: Record<string, unknown> = { a: 1 };
    cyclic.self = cyclic;
    expect(findNodeByShape(cyclic, (o) => o.nope === true)).toBeNull();
  });
});
