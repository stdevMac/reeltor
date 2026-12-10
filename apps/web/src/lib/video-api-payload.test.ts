import { describe, expect, it } from 'vitest';
import { toPublicJobSteps, toPublicVideoPoll } from './video-api-payload';

describe('toPublicVideoPoll', () => {
  it('allowlists poll fields and drops secrets, R2 keys, and source photos', () => {
    const row = {
      id: 'vid-1',
      status: 'ready',
      error: null,
      errorDisplay: null,
      creditOperationKey: 'video-hold:vid-1',
      creditOperationToken: 'secret-token',
      sourcePhotos: ['uploads/u1/photo.jpg'],
      listingMeta: { address: 'Av. Santa Fe 1234' },
      sourceUrl: 'https://example.test/listing',
      userId: 'user-1',
      orgId: 'org-1',
      outputMasterR2Key: 'videos/vid-1/master.mp4',
      outputPortraitR2Key: 'videos/vid-1/portrait.mp4',
      previewR2Key: 'videos/vid-1/preview.mp4',
      r2Key9x16: 'videos/vid-1/9x16.mp4',
      r2Key1x1: 'videos/vid-1/1x1.mp4',
      r2KeyWhatsapp: 'videos/vid-1/wa.mp4',
      r2Key16x9Unbranded: 'videos/vid-1/unbranded.mp4',
      outputStreamableUrl: 'https://streamable.test/vid-1',
    };
    const payload = toPublicVideoPoll(row);

    expect(payload).toEqual({
      id: 'vid-1',
      status: 'ready',
      error: null,
      errorDisplay: null,
    });
    expect(Object.keys(payload).sort()).toEqual([
      'error',
      'errorDisplay',
      'id',
      'status',
    ]);
    const json = JSON.stringify(payload);
    expect(json).not.toContain('secret-token');
    expect(json).not.toContain('video-hold:vid-1');
    expect(json).not.toContain('uploads/u1/photo.jpg');
    expect(json).not.toContain('Av. Santa Fe 1234');
    expect(json).not.toContain('videos/vid-1/master.mp4');
  });
});

describe('toPublicJobSteps', () => {
  it('drops videoId, attempts, and the bigint id', () => {
    const startedAt = new Date('2026-09-07T12:00:00.000Z');
    const rows = [
      {
        id: 99n,
        videoId: 'vid-1',
        step: 'clips',
        status: 'running',
        attempts: 3,
        error: null,
        startedAt,
        completedAt: null,
      },
    ];
    const payload = toPublicJobSteps(rows);
    expect(payload).toEqual([
      {
        step: 'clips',
        status: 'running',
        startedAt,
        completedAt: null,
        error: null,
      },
    ]);
    expect(JSON.stringify(payload)).not.toContain('vid-1');
  });
});
