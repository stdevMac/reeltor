import { describe, expect, it } from 'vitest';
import { toPublicListingPhoto } from './listing-photos-api-payload';

describe('toPublicListingPhoto', () => {
  it('allowlists media-manager fields and drops claim / provider secrets', () => {
    const classifiedAt = new Date('2026-09-07T12:00:00.000Z');
    const row = {
      id: 'photo-1',
      listingId: 'listing-1',
      r2Key: 'uploads/u1/photo.jpg',
      caption: 'Living room',
      isPublic: true,
      orderIndex: 2,
      touchedUpR2Key: 'uploads/u1/photo-touch.jpg',
      roomTag: 'living',
      classificationStatus: 'classified',
      classificationError: null,
      classifiedAt,
      createdAt: new Date('2026-09-01T00:00:00.000Z'),
      classificationGeneration: 3,
      classificationClaimToken: 'claim-secret',
      classificationClaimProtocolVersion: 2,
      classificationClaimExpiresAt: new Date('2099-01-01T00:00:00.000Z'),
      classificationProviderState: 'in_flight',
      classificationProviderAttemptToken: 'attempt-secret',
      classificationProviderStartedAt: new Date('2026-09-07T11:00:00.000Z'),
      classificationProviderResult: '{"raw":true}',
      classificationProviderReconciliationOutcome: 'ok',
      classificationProviderReconciliationReason: 'matched',
      classificationProviderReconciledAttemptReference: 'ref-1',
      classificationProviderReconciledAt: new Date('2026-09-07T11:30:00.000Z'),
    };
    const payload = toPublicListingPhoto(row, {
      url: 'https://cdn.test/photo.jpg',
      touchedUrl: 'https://cdn.test/photo-touch.jpg',
    });

    expect(payload).toEqual({
      id: 'photo-1',
      r2Key: 'uploads/u1/photo.jpg',
      caption: 'Living room',
      isPublic: true,
      orderIndex: 2,
      touchedUpR2Key: 'uploads/u1/photo-touch.jpg',
      url: 'https://cdn.test/photo.jpg',
      touchedUrl: 'https://cdn.test/photo-touch.jpg',
      roomTag: 'living',
      classificationStatus: 'classified',
      classificationError: null,
      classifiedAt: '2026-09-07T12:00:00.000Z',
    });
    expect(Object.keys(payload).sort()).toEqual([
      'caption',
      'classificationError',
      'classificationStatus',
      'classifiedAt',
      'id',
      'isPublic',
      'orderIndex',
      'r2Key',
      'roomTag',
      'touchedUpR2Key',
      'touchedUrl',
      'url',
    ]);
    const json = JSON.stringify(payload);
    expect(json).not.toContain('claim-secret');
    expect(json).not.toContain('attempt-secret');
    expect(json).not.toContain('listing-1');
    expect(json).not.toContain('in_flight');
    expect(json).not.toContain('{"raw":true}');
  });
});
