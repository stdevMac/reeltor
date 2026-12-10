// apps/web/src/app/robots.txt/route.test.ts
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AI_CRAWLER_ALLOWLIST, PRIVATE_PATHS, buildRobotsTxt } from '@/lib/robots-txt';

const BASE = 'https://example.test';
const body = buildRobotsTxt({ baseUrl: BASE });

describe('robots.txt golden contract', () => {
  it('keeps the wildcard rule that robots.ts emitted', () => {
    expect(body).toContain('User-agent: *');
    expect(body).toContain('Allow: /');
    for (const path of PRIVATE_PATHS) expect(body).toContain(`Disallow: ${path}`);
  });

  it('still names every allow-listed AI crawler', () => {
    for (const agent of AI_CRAWLER_ALLOWLIST) {
      expect(body).toContain(`User-agent: ${agent}`);
    }
    expect(AI_CRAWLER_ALLOWLIST).toContain('ClaudeBot');
    expect(AI_CRAWLER_ALLOWLIST).toContain('GPTBot');
    expect(AI_CRAWLER_ALLOWLIST).toContain('PerplexityBot');
  });

  it('still blocks Bytespider outright', () => {
    expect(body).toMatch(/User-agent: Bytespider\nDisallow: \/\n/);
  });

  it('still points at the sitemap', () => {
    expect(body).toContain(`Sitemap: ${BASE}/sitemap.xml`);
  });

  it('advertises both AI discovery files', () => {
    expect(body).toContain(`${BASE}/llms.txt`);
    expect(body).toContain(`${BASE}/llms-full.txt`);
  });

  it('has no second route claiming /robots.txt', () => {
    expect(existsSync(new URL('../robots.ts', import.meta.url))).toBe(false);
  });
});
