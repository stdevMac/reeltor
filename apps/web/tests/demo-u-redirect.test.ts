import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEMO_AGENT_SLUG } from '@reeltor/listings';
import { demoAgentPublicRedirect } from '@/lib/demo-catalogue-media';

describe('demoAgentPublicRedirect', () => {
  it('redirects demo agent profile to /demo', () => {
    expect(demoAgentPublicRedirect('en', DEMO_AGENT_SLUG)).toBe('/en/demo');
    expect(demoAgentPublicRedirect('es-AR', 'reeltor-demo')).toBe('/es-AR/demo');
  });

  it('redirects demo listing paths to /demo/{slug}', () => {
    expect(
      demoAgentPublicRedirect('en', DEMO_AGENT_SLUG, 'demo-palermo-soho-loft'),
    ).toBe('/en/demo/demo-palermo-soho-loft');
  });

  it('returns null for real agents (no redirect)', () => {
    expect(demoAgentPublicRedirect('en', 'sofia-martinez')).toBeNull();
    expect(
      demoAgentPublicRedirect('en', 'sofia-martinez', 'loft'),
    ).toBeNull();
  });

  it('is wired into the public /u agent and listing route modules', () => {
    const root = resolve(__dirname, '../src/app/[locale]/u');
    const profile = readFileSync(resolve(root, '[slug]/page.tsx'), 'utf8');
    const listing = readFileSync(
      resolve(root, '[slug]/listings/[listingSlug]/page.tsx'),
      'utf8',
    );
    expect(profile).toContain('demoAgentPublicRedirect');
    expect(profile).toContain('permanentRedirect');
    expect(listing).toContain('demoAgentPublicRedirect');
    expect(listing).toContain('permanentRedirect');
  });
});
