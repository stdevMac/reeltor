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

describe('GET /api/videos/:id column select', () => {
  it('never loads credit secrets, source photos, or listingMeta', () => {
    const videosSelect = selectFrom('videos');
    const stepsSelect = selectFrom('jobSteps');
    expect(videosSelect).not.toContain('creditOperationToken');
    expect(videosSelect).not.toContain('creditOperationKey');
    expect(videosSelect).not.toContain('sourcePhotos');
    expect(videosSelect).not.toContain('listingMeta');
    expect(videosSelect).not.toContain('attemptToken');
    expect(videosSelect).not.toContain('userId');
    expect(stepsSelect).not.toContain('videoId');
    expect(stepsSelect).not.toContain('attempts');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(videos\)/);
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(jobSteps\)/);
  });

  it('still selects the poll and download fields', () => {
    for (const field of [
      'videos.status',
      'videos.errorDisplay',
      'videos.outputMasterR2Key',
      'videos.outputPortraitR2Key',
      'videos.r2Key9x16',
      'videos.publicSlug',
      'videos.listingId',
      'jobSteps.step',
      'jobSteps.startedAt',
    ]) {
      expect(route).toContain(field);
    }
  });
});
