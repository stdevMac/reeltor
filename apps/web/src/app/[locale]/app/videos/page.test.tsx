import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

const { orderBy, groupBy } = vi.hoisted(() => ({
  orderBy: vi.fn(),
  groupBy: vi.fn(),
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi.fn(async () => ({ id: 'user_1' })),
  ensureUserCached: vi.fn(async () => ({ id: 'user_1' })),
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: vi.fn(async ({ namespace }: { namespace: string }) => {
    const dict: Record<string, Record<string, string>> = {
      videoGallery: {
        title: 'Videos',
        emptyTitle: 'Your videos live here',
        emptyBody: 'Create a listing with photos and generate a cinematic video.',
        emptyBodyHasListings:
          'Open a listing and generate a cinematic video you can share on WhatsApp in minutes.',
        createFirst: 'Create listing',
        generateFromListing: 'Generate a video from a listing',
      },
      video: {
        vibeCinematic: 'Cinematic',
        vibeWarm: 'Warm',
        vibeModern: 'Modern',
      },
      share: {
        copy: 'Copy',
        copied: 'Copied',
        whatsapp: 'WhatsApp',
      },
    };
    return (key: string) => dict[namespace]?.[key] ?? key;
  }),
}));

vi.mock('@/env', () => ({
  env: { APP_URL: 'https://reeltor.example' },
}));

vi.mock('@reeltor/storage-notify/r2', () => ({
  publicDownload: vi.fn(),
}));

vi.mock('@reeltor/listings', () => ({
  getCoverPhotos: vi.fn(async () => ({})),
}));

vi.mock('../_components/share-video-actions', () => ({
  ShareVideoActions: () => null,
}));

vi.mock('../_components/share-text', () => ({
  buildWhatsAppShareText: () => 'share text',
}));

vi.mock('drizzle-orm', () => ({
  and: vi.fn(() => 'and'),
  count: vi.fn(() => 'count'),
  desc: vi.fn(() => 'desc'),
  eq: vi.fn(() => 'eq'),
  like: vi.fn(() => 'like'),
  or: vi.fn(() => 'or'),
}));

const listingCount = vi.hoisted(() =>
  vi.fn(async () => [] as Array<{ id: string }>),
);
const listingsTable = vi.hoisted(() => ({
  id: 'listings.id',
  userId: 'listings.userId',
  orgId: 'listings.orgId',
  addressPublicPart: 'listings.addressPublicPart',
  addressFull: 'listings.addressFull',
  isSample: 'listings.isSample',
  updatedAt: 'listings.updatedAt',
}));
const agentProfileTable = vi.hoisted(() => ({
  userId: 'agentProfile.userId',
  timezone: 'agentProfile.timezone',
}));
const videosTable = vi.hoisted(() => ({
  createdAt: 'videos.createdAt',
  id: 'videos.id',
  status: 'videos.status',
  userId: 'videos.userId',
  orgId: 'videos.orgId',
  billingMode: 'videos.billingMode',
  acceptanceState: 'videos.acceptanceState',
  previewR2Key: 'videos.previewR2Key',
  outputMasterR2Key: 'videos.outputMasterR2Key',
}));

vi.mock('@reeltor/db', () => ({
  aggregateRecordPredicate: vi.fn(() => 'visible-videos'),
  resolveWorkspaceScope: vi.fn(async (userId: string) => ({
    kind: 'personal',
    userId,
  })),
  videos: videosTable,
  // Empty-state CTA queries listing inventory when the gallery has no videos.
  listings: listingsTable,
  agentProfile: agentProfileTable,
  db: {
    select: () => ({
      from: (table?: unknown) => ({
        // Gallery rows: select({...}).from(videos).leftJoin(listings).where().orderBy()
        leftJoin: () => ({ where: () => ({ orderBy }) }),
        where: () => {
          if (table === listingsTable) {
            return {
              orderBy: () => ({
                limit: listingCount,
              }),
            };
          }
          if (table === agentProfileTable) {
            return {
              limit: async () => [{ timezone: 'UTC' }],
            };
          }
          // Per-status counts: select({ status, n }).from(videos).where().groupBy()
          return { groupBy };
        },
      }),
    }),
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
  users: { email: 'email', id: 'id' },
}));

import VideosPage from './page';

describe('VideosPage', () => {
  it('renders the page heading in the empty gallery state', async () => {
    orderBy.mockResolvedValueOnce([]);
    groupBy.mockResolvedValueOnce([]);

    const element = await VideosPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve({}),
    });

    const html = renderToStaticMarkup(element);
    expect(html).toContain('<h1');
    expect(html).toContain('Videos');
    expect(html).toContain('Your videos live here');
    expect(html).toContain('/en/app/listings/new');
    expect(html).toContain('min-h-11');
  });

  it('deep-links the empty CTA to the most recent listing video tab', async () => {
    listingCount.mockResolvedValueOnce([{ id: 'listing-abc' }]);
    orderBy.mockResolvedValueOnce([]);
    groupBy.mockResolvedValueOnce([]);

    const element = await VideosPage({
      params: Promise.resolve({ locale: 'en' }),
      searchParams: Promise.resolve({}),
    });

    const html = renderToStaticMarkup(element);
    expect(html).toContain('/en/app/listings/listing-abc?tab=video');
    expect(html).toContain('Generate a video from a listing');
  });
});
