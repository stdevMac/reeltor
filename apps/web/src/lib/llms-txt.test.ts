// apps/web/src/lib/llms-txt.test.ts
import { describe, expect, it } from 'vitest';
import { MARKET_CODES } from '@reeltor/listings';
import { locales } from '@reeltor/i18n';
import { SUPPORTED_IMPORT_PORTAL_LABELS } from '@/lib/supported-portals';
import { buildLlmsFullTxt, buildLlmsTxt } from './llms-txt';

const BASE = 'https://example.test';

describe('buildLlmsTxt', () => {
  const body = buildLlmsTxt({ baseUrl: BASE });

  it('uses the base URL it is given and never a hardcoded host', () => {
    expect(body).toContain(`${BASE}/llms-full.txt`);
    expect(body).not.toContain(['tryrealtor', 'app'].join('.'));
    expect(body).not.toContain('localhost');
  });

  it('lists every locale the app actually serves', () => {
    for (const locale of locales) expect(body).toContain(`${BASE}/${locale}`);
  });

  it('carries no banned dash', () => {
    expect(/[–—]/.test(body)).toBe(false);
  });
});

describe('buildLlmsFullTxt', () => {
  const short = buildLlmsTxt({ baseUrl: BASE });
  const full = buildLlmsFullTxt({ baseUrl: BASE });

  it('is a superset: every URL in llms.txt is also in llms-full.txt', () => {
    const urls = short.match(/https:\/\/example\.test\S*/g) ?? [];
    expect(urls.length).toBeGreaterThan(3);
    for (const url of urls) expect(full).toContain(url);
  });

  it('names every market the product supports, not just the launch market', () => {
    for (const market of MARKET_CODES) expect(full).toContain(market);
  });

  it('names every portal the importer actually reads', () => {
    for (const label of SUPPORTED_IMPORT_PORTAL_LABELS) expect(full).toContain(label);
  });

  it('carries no banned dash', () => {
    expect(/[–—]/.test(full)).toBe(false);
  });
});
