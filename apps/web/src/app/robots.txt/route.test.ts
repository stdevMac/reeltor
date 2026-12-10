// apps/web/src/app/robots.txt/route.test.ts
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  AI_CRAWLER_ALLOWLIST,
  AI_SEARCH_CRAWLERS,
  AI_TRAINING_CRAWLERS,
  PRIVATE_PATHS,
  PUBLIC_API_ALLOWLIST,
  buildRobotsTxt,
} from '@/lib/robots-txt';

const BASE = 'https://example.test';
const body = buildRobotsTxt({ baseUrl: BASE });

describe('robots.txt golden contract', () => {
  it('keeps the wildcard rule and allows public media/catalog APIs', () => {
    expect(body).toContain('User-agent: *');
    expect(body).toContain('Allow: /');
    for (const path of PUBLIC_API_ALLOWLIST) expect(body).toContain(`Allow: ${path}`);
    for (const path of PRIVATE_PATHS) expect(body).toContain(`Disallow: ${path}`);
    expect(PRIVATE_PATHS).toContain('/*/setup');
    expect(PRIVATE_PATHS).toContain('/*/vi/');
  });

  it('still names every allow-listed AI crawler', () => {
    for (const agent of AI_CRAWLER_ALLOWLIST) {
      expect(body).toContain(`User-agent: ${agent}`);
    }
    expect(AI_CRAWLER_ALLOWLIST).toContain('ClaudeBot');
    expect(AI_CRAWLER_ALLOWLIST).toContain('GPTBot');
    expect(AI_CRAWLER_ALLOWLIST).toContain('PerplexityBot');
    expect(AI_CRAWLER_ALLOWLIST).toContain('DuckAssistBot');
  });

  it('supports search-only and block AI crawler policies plus dynamic branding', () => {
    const searchOnly = buildRobotsTxt({
      baseUrl: BASE,
      brand: 'Northstar Realty',
      aiPolicy: 'search-only',
    });
    expect(searchOnly).toContain('# Northstar Realty');
    for (const bot of AI_SEARCH_CRAWLERS) {
      expect(searchOnly).toContain(`User-agent: ${bot}\nAllow: /`);
    }
    for (const bot of AI_TRAINING_CRAWLERS) {
      expect(searchOnly).toContain(`User-agent: ${bot}\nDisallow: /`);
    }

    const blocked = buildRobotsTxt({ baseUrl: BASE, aiPolicy: 'block' });
    for (const bot of AI_CRAWLER_ALLOWLIST) {
      expect(blocked).toContain(`User-agent: ${bot}\nDisallow: /`);
    }
  });

  it('still blocks Bytespider outright', () => {
    expect(body).toMatch(/User-agent: Bytespider\nDisallow: \/\n/);
  });

  it('still points at the sitemap', () => {
    expect(body).toContain(`Sitemap: ${BASE}/sitemap.xml`);
  });

  it('advertises AI discovery files, feeds, and MCP', () => {
    expect(body).toContain(`${BASE}/llms.txt`);
    expect(body).toContain(`${BASE}/llms-full.txt`);
    expect(body).toContain(`${BASE}/feed.xml`);
    expect(body).toContain(`${BASE}/.well-known/mcp.json`);
  });

  it('has no second route claiming /robots.txt', () => {
    expect(existsSync(new URL('../robots.ts', import.meta.url))).toBe(false);
  });
});
