// @vitest-environment happy-dom
//
// L2: the create + edit listing pages build the `marketOptions` label dict
// passed to <ListingForm>. The bug was that both pages hard-coded only
// AR/BR/UAE/US, so the form's `MARKETS.map(... labels.marketOptions[m] ?? m)`
// fell back to the RAW market code for MX/ES/UK (e.g. an <option> reading
// "MX" instead of "México (MX)"). The localized labels already exist in all
// three message catalogs under `listings.marketOptions.*` — they just weren't
// wired into the dict.
//
// Approach: stub <ListingForm> with a prop-capturing component so we can read
// the exact `marketOptions` dict each page passes it, mock `next-intl/server`
// to resolve out of the REAL i18n catalogs (so a missing/raw label surfaces),
// stub the heavy server deps + child components, then `await` + render the
// page and assert MX/ES/UK carry localized (non-raw-code) labels.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import { MARKET_CODES } from '@reeltor/listings/markets';

type AnyMessages = Record<string, unknown>;

function resolve(messages: AnyMessages, path: string): unknown {
  return path.split('.').reduce<unknown>((acc, segment) => {
    if (acc && typeof acc === 'object' && segment in (acc as Record<string, unknown>)) {
      return (acc as Record<string, unknown>)[segment];
    }
    return undefined;
  }, messages);
}

// Resolve translations from the real `en` catalog. A missing key throws —
// so if a label key were absent the test would fail loudly rather than
// silently passing on a raw code.
vi.mock('next-intl', () => ({
  useTranslations: (namespace?: string) => (key: string) => {
    const fullKey = namespace ? `${namespace}.${key}` : key;
    const value = resolve(enMessages as AnyMessages, fullKey);
    return typeof value === 'string' ? value : fullKey;
  },
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: () => {},
  getTranslations: async ({ namespace }: { namespace?: string }) => {
    return (key: string) => {
      const fullKey = namespace ? `${namespace}.${key}` : key;
      const value = resolve(enMessages as AnyMessages, fullKey);
      if (typeof value !== 'string') {
        throw new Error(`missing translation key ${fullKey}`);
      }
      return value;
    };
  },
}));

// Prop-capturing <ListingForm> stub. Both pages render exactly one
// <ListingForm>; we record the `marketOptions` dict it receives.
let capturedMarketOptions: Record<string, string> | null = null;
let capturedInitial: { m2?: number | null } | null | undefined;
vi.mock('../src/app/[locale]/app/listings/_form', () => ({
  ListingForm: (props: {
    labels: { marketOptions: Record<string, string> };
    initial?: { m2?: number | null } | null;
  }) => {
    capturedInitial = props.initial;
    capturedMarketOptions = props.labels.marketOptions;
    return null;
  },
}));

// Flyer import panel is a client component that calls useRouter.
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
  usePathname: () => '/en/app/listings/new',
  useSearchParams: () => new URLSearchParams(),
}));

// ── Server deps + heavy children, stubbed so each page can render. ──
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: 'user-1', email: 'a@test.local' }),
  ensureUserCached: async () => ({ id: 'user-1', email: 'a@test.local' }),
}));
vi.mock('@/lib/org-context', () => ({
  getVisibleScope: async () => ({ kind: 'personal', userId: 'user-1' }),
}));
let listingOverrides: Record<string, unknown> = {};
vi.mock('@reeltor/listings', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@reeltor/listings');
  return {
    ...actual,
    getAgentProfileByUserId: async () => null,
    getListingPrivate: async () => ({
      id: '11111111-1111-4111-8111-111111111111',
      slug: 'l-1',
      market: 'AR',
      status: 'draft',
      publicSlug: null,
      operationType: 'sale',
      priceCents: null,
      currency: 'ARS',
      rentalRequirements: null,
      addressPublicPart: 'Somewhere',
      addressFull: 'Somewhere 123',
      acceptsViewings: false,
      fieldVisibility: {},
      ...listingOverrides,
    }),
    getStoredMatchesForListing: async () => [],
    buildFirstTouchDraft: () => '',
    summarizeMatchReason: () => '',
    isFieldPublic: () => false,
    PUBLIC_FIELDS: [],
  };
});

// ── Create-page-only deps. ──
vi.mock('../src/app/[locale]/app/listings/_actions', () => ({
  createListingAction: () => async () => {},
  updateListingAction: () => async () => {},
  refreshMatchScoresAction: () => async () => {},
  setFieldVisibilityAction: () => async () => {},
}));
vi.mock('@/lib/listing-import', () => ({ loadImportForUser: async () => null }));
// The edit page resolves access via the team-aware wrapper; stub it so the
// real getOrgContext never runs a live query against the fake 'user-1' id.
vi.mock('@/lib/team-access', () => ({
  getAppAccess: async () => ({
    hasAccess: true,
    hasMediaSpendAccess: true,
    spendDownExpiresAt: null,
    status: 'active',
    plan: 'solo',
    accessSource: 'subscription',
    inheritedFromOwner: false,
  }),
}));
vi.mock('@/lib/credit-display', () => ({
  loadCreditDisplayProjection: vi.fn(async () => ({
    state: 'ready',
    workspace: 'personal',
    orgId: null,
    balances: {
      message: 0,
      video: 0,
      touchup: 0,
      staging: 0,
      voice: 0,
      post: 0,
    },
  })),
  balancesForDisplay: (projection: { balances: Record<string, number> | null }) =>
    projection.balances ?? {},
}));
vi.mock('../src/app/[locale]/app/listings/new/_import-field', () => ({
  ImportFromUrlField: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/new/_import-photos', () => ({
  ImportPhotos: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/new/_import-status', () => ({
  ImportStatus: () => null,
}));

// ── Edit-page-only deps. The edit page runs a Promise.all of chained
// Drizzle queries before building its labels; a minimal chainable stub
// resolves them all to empty result sets. ──
// Builder methods all return the same chainable object; the chain is awaitable
// (resolves to []). `delete`/`returning` are included so the global test
// teardown's `db.delete(users)...returning()` cleanup is a harmless no-op
// against this mock rather than throwing.
const chain: Record<string, unknown> = {
  then: (resolve: (v: unknown[]) => unknown) => resolve([]),
};
['select', 'from', 'where', 'limit', 'orderBy', 'delete', 'returning', 'insert', 'values', 'update', 'set'].forEach((m) => {
  chain[m] = () => chain;
});
let videoRows: unknown[] = [];
const videoChain: Record<string, unknown> = {
  then: (resolve: (v: unknown[]) => unknown) => resolve(videoRows),
};
['where', 'orderBy', 'limit'].forEach((m) => {
  videoChain[m] = () => videoChain;
});
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@reeltor/db');
  return {
    ...actual,
    db: {
      ...chain,
      select: () => ({
        ...chain,
        from: (table: unknown) => (table === actual.videos ? videoChain : chain),
      }),
    },
    getBalance: async () => 0,
    loadWhatsappPairing: async () => ({ usable: false }),
    // The edit page resolves the visible scope via getOrgContext; return null so
    // the fake 'user-1' id never runs a live users.active_org_id query.
    getOrgContext: async () => null,
  };
});
vi.mock('@reeltor/storage-notify/r2', () => ({ publicDownload: async () => null }));
vi.mock('@/lib/listing-events', () => ({
  getListingAnalytics: async () => ({
    since: new Date(),
    counts: { view: 0, wa_click: 0, contact_open: 0 },
    daily: [],
  }),
}));
vi.mock('../src/app/[locale]/app/listings/[id]/_actions', () => ({
  togglePublishAction: () => async () => {},
  renewPublicLinkAction: () => async () => {},
  setAcceptsViewingsAction: () => async () => {},
  deleteListingAction: () => async () => {},
}));
// Heavy edit-page child components — stub to null. `ListingTabs` is special:
// the <ListingForm> we want to capture lives inside one tab's `content`, so
// the stub must render that content (otherwise the form never mounts).
vi.mock('../src/app/[locale]/app/listings/[id]/_components/listing-tabs', () => ({
  ListingTabs: ({ tabs }: { tabs: Array<{ content: React.ReactNode }> }) => (
    <>{tabs.map((t, i) => <div key={i}>{t.content}</div>)}</>
  ),
}));
vi.mock('../src/app/[locale]/app/listings/[id]/_components/media-manager', () => ({
  MediaManager: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/[id]/_components/resumen-panel', () => ({
  ResumenPanel: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/[id]/_components/video-panel', () => ({
  VideoPanel: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/[id]/_components/delete-listing-dialog', () => ({
  DeleteListingDialog: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/[id]/_components/matching-panel', () => ({
  MatchingPanel: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/[id]/_components/analytics-panel', () => ({
  AnalyticsPanel: () => null,
}));
vi.mock('../src/app/[locale]/app/listings/[id]/_components/rental-requirements-card', () => ({
  RentalRequirementsCard: () => null,
}));
vi.mock('../../settings/_components/copy-link', () => ({ CopyLink: () => null }));
vi.mock('../src/app/[locale]/app/settings/_components/copy-link', () => ({
  CopyLink: () => null,
}));

beforeEach(() => {
  capturedMarketOptions = null;
  listingOverrides = {};
  videoRows = [];
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

// The localized en labels we expect to be wired through for the
// previously-missing markets (must NOT be the raw 2/3-letter codes).
const EXPECTED_EN: Record<string, string> = {
  MX: 'Mexico (MX)',
  ES: 'Spain (ES)',
  UK: 'United Kingdom (UK)',
};

async function renderCreatePage(sp: Record<string, string> = {}) {
  const { default: NewListingPage } = await import(
    '../src/app/[locale]/app/listings/new/page'
  );
  const ui = await NewListingPage({
    params: Promise.resolve({ locale: 'en' }),
    searchParams: Promise.resolve(sp),
  });
  render(ui);
}

async function renderEditPage() {
  const { default: EditListingPage } = await import(
    '../src/app/[locale]/app/listings/[id]/page'
  );
  const ui = await EditListingPage({
    params: Promise.resolve({ locale: 'en', id: '11111111-1111-4111-8111-111111111111' }),
    searchParams: Promise.resolve({}),
  });
  render(ui);
}

function assertAllMarketsLocalized(opts: Record<string, string> | null) {
  expect(opts).not.toBeNull();
  // Every market the form iterates must have a label.
  for (const code of MARKET_CODES) {
    expect(opts![code], `marketOptions.${code} missing`).toBeTruthy();
  }
  // The previously-dropped markets must carry their localized label, not
  // the raw code the form would otherwise fall back to.
  for (const [code, label] of Object.entries(EXPECTED_EN)) {
    expect(opts![code]).toBe(label);
    expect(opts![code]).not.toBe(code);
  }
}

describe('listing market dropdown — localized MX/ES/UK labels (L2)', () => {
  it('create page sets a route-specific browser title', async () => {
    const mod = (await import(
      '../src/app/[locale]/app/listings/new/page'
    )) as any;

    const md = await mod.generateMetadata({
      params: Promise.resolve({ locale: 'en' }),
    });

    expect(md).toEqual({ title: 'New property' });
  });

  it('create page passes localized labels for ALL 7 markets (not raw codes)', async () => {
    await renderCreatePage();
    assertAllMarketsLocalized(capturedMarketOptions);
  });

  it('edit page passes localized labels for ALL 7 markets (not raw codes)', async () => {
    await renderEditPage();
    assertAllMarketsLocalized(capturedMarketOptions);
  });
});

describe('a public link that tells the hidden address', () => {
  const note = /contains the address you chose to hide/;
  const open = { status: 'active', isPublished: true, isSample: false, isDemo: false };

  it('is pointed out next to it, with a way to replace it', async () => {
    listingOverrides = { ...open, publicSlug: 'somewhere-123' };
    await renderEditPage();
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Create new link' })).toBeTruthy();
  });

  it('is pointed out when only the link of a video tells it', async () => {
    listingOverrides = { ...open, publicSlug: 'bright-flat' };
    videoRows = [{ id: 'v1', status: 'done', publicSlug: 'somewhere-123-0123456789abcdef' }];
    await renderEditPage();
    expect(screen.getByText(note)).toBeTruthy();
  });

  it('is not when the link tells nothing', async () => {
    listingOverrides = { ...open, publicSlug: 'bright-flat' };
    await renderEditPage();
    expect(screen.queryByText(note)).toBeNull();
  });
});
