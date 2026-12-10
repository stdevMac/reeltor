import { beforeEach, describe, expect, it, vi } from 'vitest';

const notFoundMock = vi.hoisted(() =>
  vi.fn(() => {
    throw new Error('not found');
  }),
);
const computeOpenSlotsMock = vi.hoisted(() => vi.fn(async () => []));
const selectMock = vi.hoisted(() => vi.fn());

function selectChain(rows: unknown[]) {
  return {
    from: () => ({
      where: () => ({
        limit: async () => rows,
      }),
    }),
  };
}

vi.mock('next/navigation', () => ({
  notFound: notFoundMock,
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => 'eq'),
}));

vi.mock('@reeltor/scheduling', () => ({
  computeOpenSlots: computeOpenSlotsMock,
}));

vi.mock('@reeltor/listings', () => ({
  isPubliclyServeable: (listing: {
    isPublished: boolean;
    isSample: boolean;
    isDemo: boolean;
    status: string;
  }) =>
    listing.isPublished === true &&
    listing.isSample !== true &&
    listing.isDemo !== true &&
    listing.status === 'active',
}));

vi.mock('@/env', () => ({
  env: {
    NEXT_PUBLIC_TURNSTILE_SITE_KEY: undefined,
  },
}));

vi.mock('@reeltor/db', () => ({
  db: {
    select: selectMock,
  },
  listings: {
    id: 'listings.id',
    userId: 'listings.userId',
    publicSlug: 'listings.publicSlug',
    acceptsViewings: 'listings.acceptsViewings',
    status: 'listings.status',
    isPublished: 'listings.isPublished',
    isSample: 'listings.isSample',
    isDemo: 'listings.isDemo',
  },
  agentProfile: {
    userId: 'agentProfile.userId',
    timezone: 'agentProfile.timezone',
  },
}));

vi.mock('../src/app/[locale]/p/[slug]/book/BookingForm', () => ({
  BookingForm: () => null,
}));

describe('booking page visibility gate', () => {
  beforeEach(() => {
    vi.resetModules();
    notFoundMock.mockClear();
    computeOpenSlotsMock.mockClear();
    selectMock.mockReset();
  });

  it('does not expose a booking form for unpublished listings', async () => {
    selectMock
      .mockReturnValueOnce(
        selectChain([
          {
            id: 'listing-1',
            userId: 'user-1',
            accepts: true,
            status: 'active',
            isPublished: false,
            isSample: false,
            isDemo: false,
          },
        ]),
      )
      .mockReturnValueOnce(selectChain([{ tz: 'America/New_York' }]));

    const { default: BookPage } = await import(
      '../src/app/[locale]/p/[slug]/book/page'
    );

    await expect(
      BookPage({
        params: Promise.resolve({ locale: 'en', slug: 'unpublished-listing' }),
      }),
    ).rejects.toThrow('not found');
    expect(notFoundMock).toHaveBeenCalledTimes(1);
    expect(computeOpenSlotsMock).not.toHaveBeenCalled();
  });
});
