import { expect, it, vi } from 'vitest';

const ID = '11111111-1111-4111-8111-111111111111';
const team = vi.hoisted(() => ({ canSeeAll: true, listing: {} as object | null }));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
  useRouter: () => ({}),
  usePathname: () => '',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
  setRequestLocale: () => {},
}));
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: 'user-1' }),
  ensureUserCached: async () => ({ id: 'user-1' }),
}));
vi.mock('@/lib/org-context', () => ({
  getVisibleScope: async () => ({ scope: {}, canSeeAll: team.canSeeAll, org: null }),
}));
vi.mock('@reeltor/listings', async () => ({
  ...(await vi.importActual<Record<string, unknown>>('@reeltor/listings')),
  getListingPrivate: async () => null,
  getListingForViewers: async () => team.listing,
}));

async function open() {
  const { default: Page } = await import('../src/app/[locale]/app/listings/[id]/page');
  return Page({
    params: Promise.resolve({ locale: 'en', id: ID }),
    searchParams: Promise.resolve({}),
  } as never);
}

it("opens a teammate's listing in the read-only page", async () => {
  await expect(open()).rejects.toThrow(`redirect /en/app/listings/company/${ID}`);
}, 60_000);

it('hides it from someone who may not see the team, and when it is not theirs', async () => {
  team.canSeeAll = false;
  await expect(open()).rejects.toThrow('not found');
  team.canSeeAll = true;
  team.listing = null;
  await expect(open()).rejects.toThrow('not found');
});
