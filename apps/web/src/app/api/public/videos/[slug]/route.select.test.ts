import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const route = readFileSync(resolve(__dirname, 'route.ts'), 'utf8');

function selectFrom(table: string): string {
  const match = route.match(
    new RegExp(`\\.select\\(\\{([\\s\\S]*?)\\}\\)\\s*\\n\\s*\\.from\\(${table}\\)`),
  );
  expect(match, `missing .select({...}).from(${table})`).not.toBeNull();
  return match![1];
}

describe('GET /api/public/videos/:slug column select', () => {
  it('never loads credit secrets, source photos, or retry tokens', () => {
    const columns = selectFrom('videos');
    expect(columns).not.toContain('creditOperationToken');
    expect(columns).not.toContain('creditOperationKey');
    expect(columns).not.toContain('sourcePhotos');
    expect(columns).not.toContain('attemptToken');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(videos\)/);
  });

  it('still selects play and frozen-price fields', () => {
    const columns = selectFrom('videos');
    expect(columns).toContain('videos.id');
    expect(columns).toContain('videos.userId');
    expect(columns).toContain('videos.listingId');
    expect(columns).toContain('videos.status');
    expect(columns).toContain('videos.outputMasterR2Key');
    expect(columns).toContain('videos.outputStreamableUrl');
    expect(columns).toContain('videos.listingMeta');
  });

  it('never loads stripeCustomerId or email into the handler', () => {
    const columns = selectFrom('users');
    expect(columns).not.toContain('stripeCustomerId');
    expect(columns).not.toContain('email');
    expect(columns).toContain('users.brandName');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(users\)/);
  });

  it('never loads calendarFeedToken, personal WhatsApp, or voice sample', () => {
    const columns = selectFrom('agentProfile');
    expect(columns).not.toContain('calendarFeedToken');
    expect(columns).not.toContain('personalWhatsappE164');
    expect(columns).not.toContain('voiceSampleR2Key');
    expect(columns).toContain('agentProfile.displayName');
    expect(columns).toContain('agentProfile.slug');
    expect(columns).toContain('agentProfile.market');
    expect(columns).toContain('agentProfile.avatarR2Key');
    expect(columns).toContain('agentProfile.palette');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(agentProfile\)/);
  });

  it('still loads the full listing row for projectPublic visibility', () => {
    expect(route).toMatch(/\.select\(\)\s*\n\s*\.from\(listings\)/);
  });
});
