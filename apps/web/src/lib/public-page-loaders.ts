import { eq, and } from 'drizzle-orm';
import {
  getPublicAgentProfile,
  listPublicListings,
  listDemoListings,
  getListingPublicBySlug,
  listPublicListingPhotos,
  getDemoListingBySlug,
  listDemoListingPhotos,
  getReadyVideoForListing,
  getReadyVideoForListingInLanguage,
  getMarketProfile,
  resolveMarket,
  publicListingTitle,
  resolveAgentSlugLookup,
  getListingPhotoSummaries,
  type PublicListing,
  type MarketCode,
} from '@reeltor/listings';
import type { ChatLocale } from '@reeltor/conversation';
import { agentProfile, loadWhatsappPairing, videos, mediaAiDisclosures, getSetting, db } from '@reeltor/db';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { getInstanceConfig, type VideoEngine } from '@/lib/instance-config';
import {
  publicCoverSrcSet,
  publicCoverUrl,
  publicPhotoSrcSet,
  publicPhotoUrl,
} from '@/lib/public-cover';
import { buildWaUrl } from '@/lib/wa-deep-link';
import { resolvePrimaryAgentUserId } from '@/lib/primary-agent';
import { publicHostName, publicOrigin, publicProfileUrlAbsolute } from '@/lib/public-url';
import {
  applyDemoListingLocaleCopy,
  applyDemoListingsLocaleCopy,
} from '@/lib/demo-listing-locale';
import {
  demoCatalogueCoverUrl,
  demoCataloguePhotos,
  demoCataloguePublicUrl,
  demoCatalogueVideo,
  demoHubShareUrl,
  demoListingCanonicalUrl,
  demoListingShareUrl,
} from '@/lib/demo-catalogue-media';
import type { GalleryPhoto } from '@/app/[locale]/u/[slug]/listings/[listingSlug]/_gallery';

/**
 * Map an app URL locale (es-AR | en | pt-BR) to the short ChatLocale the demo
 * video resolver tags rows with (es | en | pt). Mirrors @reeltor/pipeline's
 * localeToLang. Without this, a pt-BR visitor's per-locale demo video lookup
 * misses the 'pt' row and falls back to Spanish.
 */
export function toChatLocale(locale: string): ChatLocale {
  if (locale.startsWith('pt')) return 'pt';
  if (locale.startsWith('en')) return 'en';
  return 'es';
}

// Non-null public agent profile (getPublicAgentProfile returns `… | null`).
type PublicAgentProfile = NonNullable<
  Awaited<ReturnType<typeof getPublicAgentProfile>>
>;

// First-photo thumbnail + total public-photo count for a listing card.
// `thumbSrcSet` is present when the thumb is served by the resizing endpoint;
// catalogue fallbacks ship a single public URL.
type ListingPhotoData = {
  thumbUrl: string | null;
  thumbSrcSet?: string;
  photoCount: number;
};

// Exactly the values the current u/[slug]/page.tsx JSX reads from locals.
export interface AgentProfilePageData {
  profile: PublicAgentProfile; // non-null profile
  listings: PublicListing[]; // active only
  visibleCount: number;
  avatarUrl: string | null;
  voiceSampleUrl: string | null;
  agentTrustFields: {
    licenseNumber: string | null;
    areasServed: string[];
    instagram: string | null;
    tiktok: string | null;
    businessHours: string | null;
    timezone: string | null;
  };
  // BUSINESS WhatsApp E.164 (whatsapp_sessions workJid) or null — the JSON-LD
  // telephone field reads this directly, so it must travel with the data.
  waPhone: string | null;
  ctaHref: string | null; // WhatsApp deep link, null when no business number
  telegramHref?: string | null;
  listingPhotos: Record<string, ListingPhotoData>;
}

const AI_VIDEO_ENGINES = new Set(['veo', 'fal', 'google_veo', 'openrouter']);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The bot of the instance, on the pages of the one agent who gets its messages. */
export async function telegramBotOf(agentSlug: string | null): Promise<string | null> {
  const username = agentSlug ? await resolveTelegramBotUsername() : null;
  if (!username) return null;
  const receiver = await resolvePrimaryAgentUserId();
  if (!receiver) return null;
  const [page] = await db
    .select({ userId: agentProfile.userId })
    .from(agentProfile)
    .where(eq(agentProfile.slug, agentSlug!))
    .limit(1);
  return page?.userId === receiver ? username : null;
}

export async function resolveTelegramBotUsername(): Promise<string | null> {
  let raw: string | undefined;
  try {
    raw = await getSetting('TELEGRAM_BOT_USERNAME');
  } catch {
    raw = process.env.TELEGRAM_BOT_USERNAME;
  }
  return cleanBotUsername(raw) ?? (await lookUpBotUsername());
}

function cleanBotUsername(raw: string | null | undefined): string | null {
  const cleaned = raw?.trim().replace(/^@/, '');
  return cleaned && /^[A-Za-z0-9_]{3,64}$/.test(cleaned) ? cleaned : null;
}

const BOT_USERNAME_TTL_MS = 60 * 60_000;
const BOT_USERNAME_RETRY_MS = 5 * 60_000;
let botUsernameCache: { token: string; value: string | null; until: number } | null = null;

/** A saved bot token is enough: Telegram tells us the username behind it. */
async function lookUpBotUsername(): Promise<string | null> {
  let token: string | undefined;
  try {
    token = (await getSetting('TELEGRAM_BOT_TOKEN'))?.trim();
  } catch {
    token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  }
  if (!token) return null;
  if (botUsernameCache?.token === token && botUsernameCache.until > Date.now()) {
    return botUsernameCache.value;
  }
  let value: string | null = null;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/getMe`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(2_000),
    });
    const body = (await res.json()) as { result?: { username?: string } };
    value = cleanBotUsername(body.result?.username);
  } catch {
    // Telegram is unreachable: the page simply has no Telegram button for now.
  }
  botUsernameCache = {
    token,
    value,
    until: Date.now() + (value ? BOT_USERNAME_TTL_MS : BOT_USERNAME_RETRY_MS),
  };
  return value;
}

export function buildTelegramDeepLink(
  username: string,
  startParam?: string | null,
): string {
  const base = `https://t.me/${encodeURIComponent(username)}`;
  if (!startParam) return base;
  const sanitized = startParam.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64);
  return sanitized ? `${base}?start=${encodeURIComponent(sanitized)}` : base;
}

export function resolveIsAiVideoFromMeta(
  video: { listingMeta?: { videoEngine?: unknown } | null } | null | undefined,
  fallbackEngine: VideoEngine = 'slideshow',
): boolean {
  const engine = video?.listingMeta?.videoEngine;
  if (typeof engine === 'string') {
    const normalized = engine.trim().toLowerCase();
    if (AI_VIDEO_ENGINES.has(normalized)) return true;
    if (normalized === 'slideshow') return false;
  }
  return fallbackEngine !== 'slideshow';
}

export async function resolveIsAiVideo(
  video:
    | { id?: string | null; listingMeta?: { videoEngine?: unknown } | null }
    | null
    | undefined,
  fallbackEngine?: VideoEngine,
): Promise<boolean> {
  const engine = video?.listingMeta?.videoEngine;
  if (typeof engine === 'string') {
    const normalized = engine.trim().toLowerCase();
    if (AI_VIDEO_ENGINES.has(normalized)) return true;
    if (normalized === 'slideshow') return false;
  }

  if (video?.id && UUID_RE.test(video.id)) {
    try {
      const [videoRow] = await db
        .select({ listingMeta: videos.listingMeta })
        .from(videos)
        .where(eq(videos.id, video.id))
        .limit(1);
      const rowEngine = (
        videoRow?.listingMeta as { videoEngine?: unknown } | null | undefined
      )?.videoEngine;
      if (typeof rowEngine === 'string') {
        const normalized = rowEngine.trim().toLowerCase();
        if (AI_VIDEO_ENGINES.has(normalized)) return true;
        if (normalized === 'slideshow') return false;
      }
      const [disclosure] = await db
        .select({ id: mediaAiDisclosures.id })
        .from(mediaAiDisclosures)
        .where(
          and(
            eq(mediaAiDisclosures.subjectKind, 'video'),
            eq(mediaAiDisclosures.subjectId, video.id),
          ),
        )
        .limit(1);
      if (disclosure) return true;
    } catch {
      // Fall through to instance capability fallback.
    }
  }

  const resolvedFallback =
    fallbackEngine ??
    (await getInstanceConfig()
      .then((cfg) => cfg.capabilities.videoEngine)
      .catch(() => 'slideshow' as const));
  return resolvedFallback !== 'slideshow';
}

export interface OtherActiveListingItem {
  id: string;
  slug: string;
  publicSlug: string | null;
  title: string;
  priceCents: number | null;
  currency: string | null;
  operationType: 'sale' | 'rent' | 'temporary' | null;
  beds: number | null;
  baths: number | null;
  m2: number | null;
  market: MarketCode | null;
  areaUnit: 'm2' | 'sqft';
  thumbUrl: string | null;
  thumbSrcSet?: string;
}

export async function loadOtherActiveListings(args: {
  agentSlug: string;
  excludeListingId: string;
  limit?: number;
  agentMarket?: MarketCode | null;
  locale?: string;
}): Promise<OtherActiveListingItem[]> {
  const limit = args.limit ?? 3;
  if (typeof listPublicListings !== 'function') return [];
  let all: PublicListing[];
  try {
    all = await listPublicListings(args.agentSlug);
  } catch {
    return [];
  }
  const others = all
    .filter((l) => l.status === 'active' && l.id !== args.excludeListingId)
    .slice(0, limit);
  if (others.length === 0) return [];

  let summaries: Record<string, { r2Key: string; photoCount: number }> = {};
  if (typeof getListingPhotoSummaries === 'function') {
    try {
      summaries = await getListingPhotoSummaries(
        others.map((l) => l.id),
        { publicOnly: true },
      );
    } catch {
      summaries = {};
    }
  }

  return others.map((l) => {
    const summary = summaries[l.id];
    const areaUnit = getMarketProfile(
      resolveMarket(l.market as MarketCode | null, args.agentMarket ?? null),
    ).areaUnit;
    return {
      id: l.id,
      slug: l.slug,
      publicSlug: l.publicSlug,
      title: publicListingTitle(l, args.locale),
      priceCents: l.priceCents,
      currency: l.currency,
      operationType: l.operationType,
      beds: l.beds,
      baths: l.baths,
      m2: l.m2,
      market: (l.market as MarketCode | null) ?? null,
      areaUnit,
      thumbUrl: summary ? publicCoverUrl(l.id, summary.r2Key, 480) : null,
      thumbSrcSet: summary ? publicCoverSrcSet(l.id, summary.r2Key) : undefined,
    };
  });
}

// The demo agent ships without an uploaded avatar; its face is the Realtor brand
// mark (a static web asset at /brand/reeltor-mark.svg), reused so the showcase
// reads as "Realtor" instead of a generic initials placeholder. Absolute URL so
// it is valid both as an <img src> and in the agent's JSON-LD `image`. Demo-scoped
// (gated on includeDemo) — real /u agents with no avatar keep null → initials.
// Pure + exported so the gating is unit-testable without the loader's DB deps.
export function resolveDemoAvatarUrl(
  avatarUrl: string | null,
  includeDemo: boolean,
  host: string,
): string | null {
  if (avatarUrl) return avatarUrl;
  return includeDemo ? `https://${host}/brand/reeltor-mark.svg` : null;
}

export async function loadAgentProfilePage(args: {
  slug: string;
  includeDemo: boolean;
  /** Request locale — used to overlay demo catalogue copy when includeDemo. */
  locale?: string;
  // The WhatsApp CTA deep link embeds a translated prefill message
  // (publicSite.waCta.prefillProfile). The translation function lives in the
  // route (server component), so it is threaded in here to keep the built
  // `ctaHref` byte-identical to the old inline page. The value-bag type mirrors
  // next-intl's Translator signature so the route's getTranslations() result
  // assigns without a cast.
  tPublic: (key: string, vars?: Record<string, string | number | Date>) => string;
}): Promise<
  | { kind: 'redirect'; to: string }
  | { kind: 'notFound' }
  | { kind: 'ok'; data: AgentProfilePageData }
> {
  const { slug, tPublic } = args;

  // Resolve through previous_slugs so a renamed agent's old URL gets a
  // permanent (308) redirect rather than 404. permanentRedirect signals
  // SEO link-equity transfer; the prior `redirect()` returned 307 which
  // search engines treat as temporary (RISK-1).
  const resolved = await resolveAgentSlugLookup(slug);
  if (resolved && resolved.movedFrom) {
    return { kind: 'redirect', to: `/u/${resolved.canonicalSlug}` };
  }

  const profile = await getPublicAgentProfile(slug);
  if (!profile) return { kind: 'notFound' };
  // UX-REVIEW-2026-05-23 M3 — the "Active listings" grid section
  // previously rendered every publishable listing (active + pending +
  // sold), which broke buyer trust: a SOLD card under a header that
  // says "Active listings" reads as either a stale page or a stale
  // listing. Filter sold rows out of this section. We keep them in
  // `listPublicListings` so deep-link detail pages (/u/<slug>/listings/<sold-slug>)
  // still resolve — only the grid is filtered. If a "Recently sold"
  // section ever lands, it can drop the same filter.
  //
  // includeDemo is the ONLY behavioral difference from the real /u page:
  // the demo showcase pulls isDemo listings via listDemoListings.
  const allPublic = args.includeDemo
    ? await listDemoListings(slug)
    : await listPublicListings(slug);
  const active = allPublic.filter((l) => l.status === 'active');
  // Demo hub: overlay catalogue copy for the request locale so en/pt never
  // leak Spanish seed strings. Real /u agents skip this path entirely.
  const listings = args.includeDemo
    ? applyDemoListingsLocaleCopy(active, args.locale ?? 'es-AR')
    : active;
  const visibleCount = listings.length;

  let avatarUrl: string | null = null;
  if (profile.avatarR2Key) {
    try {
      avatarUrl = await publicDownload(profile.avatarR2Key, 3600);
    } catch {
      avatarUrl = null;
    }
  }
  avatarUrl = resolveDemoAvatarUrl(avatarUrl, args.includeDemo, publicHostName());

  // MISS-6 — voice sample preview, only rendered when the agent has
  // recorded one. Silent absence is the right default; we never want a
  // "no sample" placeholder on a buyer-facing surface.
  let voiceSampleUrl: string | null = null;
  if (profile.voiceSampleR2Key) {
    try {
      voiceSampleUrl = await publicDownload(profile.voiceSampleR2Key, 3600);
    } catch {
      voiceSampleUrl = null;
    }
  }

  // Trust signals (license, areas served, hours, socials) — rendered in the
  // centered header. Built once so the wrapper margin only appears when there
  // is something to show (the component itself returns null when empty).
  const agentTrustFields = {
    licenseNumber: profile.licenseNumber,
    areasServed: profile.areasServed,
    instagram: profile.instagramHandle,
    tiktok: profile.tiktokHandle,
    businessHours: profile.businessHours,
    timezone: profile.timezone,
  };

  // WhatsApp deep-link CTA (Track 10): wa.me handoff is the only inbound path
  // on the profile page — the public contact form was removed in favour of the
  // on-listing AI chat, which v1 only grounds on a single listing (so the
  // listing-less profile page keeps just this CTA). We route buyers to the
  // agent's BUSINESS WhatsApp ONLY (the AI's paired number, derived from the
  // whatsapp_sessions workJid) so messages reach the AI. The agent's PERSONAL
  // WhatsApp is never exposed here: this is an indexable public surface and the
  // raw personal line is PII (mirrors H2, which removed the same personal-number
  // fallback from /v — post-H2 /v routes business phone → agent profile link →
  // null and never the personal number). M2: when there is no business number
  // we render NO CTA — a dead "#message-agent" anchor (the old EmptyListings
  // bug) is a broken promise, and a personal-number fallback is a privacy leak.
  const { publicE164: waPhone } = await loadWhatsappPairing(profile.userId);
  // Demo hub lives at /demo (not /u/reeltor-demo, which intentionally hides
  // isDemo listings and shows an empty storefront to buyers).
  const waProfileUrl = args.includeDemo
    ? demoHubShareUrl(publicHostName())
    : publicProfileUrlAbsolute(profile.slug);
  const ctaHref = waPhone
    ? buildWaUrl({
        phoneE164: waPhone,
        message: tPublic('waCta.prefillProfile', {
          agent: profile.displayName,
          url: waProfileUrl,
          brand:
            (await getInstanceConfig().catch(() => null))?.productName || 'Realtor',
        }),
      })
    : null;

  // Fetch cover photo + count for all listings in one query, then presign.
  const listingPhotoMap = new Map<string, ListingPhotoData>();

  if (listings.length > 0) {
    const summaries = await getListingPhotoSummaries(
      listings.map((l) => l.id),
      { publicOnly: true },
    );
    // Cards go through the resizing endpoint instead of the raw R2 object:
    // capture-resolution JPEGs were shipping 2–3 MB per grid on phones.
    for (const [listingId, summary] of Object.entries(summaries)) {
      listingPhotoMap.set(listingId, {
        thumbUrl: publicCoverUrl(listingId, summary.r2Key, 480),
        thumbSrcSet: publicCoverSrcSet(listingId, summary.r2Key),
        photoCount: summary.photoCount,
      });
    }
  }

  // Surface the per-listing photo map as a plain record keyed by listing id —
  // the view reads it as data.listingPhotos[l.id].
  const listingPhotosRecord: Record<string, ListingPhotoData> = {};
  for (const [id, data] of listingPhotoMap) {
    listingPhotosRecord[id] = data;
  }

  // Demo hub: when DB photo rows are missing (partial seed / prune), fill card
  // thumbs from the immutable catalogue R2 keys so the showcase never ships
  // text-only listing cards.
  if (args.includeDemo) {
    for (const listing of listings) {
      const existing = listingPhotosRecord[listing.id];
      if (existing?.thumbUrl) continue;
      const cover = demoCatalogueCoverUrl(listing.slug);
      if (!cover) continue;
      const catalogueCount = demoCataloguePhotos(listing.slug).length;
      listingPhotosRecord[listing.id] = {
        thumbUrl: cover,
        photoCount: Math.max(existing?.photoCount ?? 0, catalogueCount),
      };
    }
  }

  const telegramUsername = args.includeDemo ? null : await telegramBotOf(args.slug);
  const telegramHref = telegramUsername ? buildTelegramDeepLink(telegramUsername) : null;

  return {
    kind: 'ok',
    data: {
      profile,
      listings,
      visibleCount,
      avatarUrl,
      voiceSampleUrl,
      agentTrustFields,
      waPhone,
      ctaHref,
      telegramHref,
      listingPhotos: listingPhotosRecord,
    },
  };
}

// ── Listing-detail page (Task 5) ────────────────────────────────────────────

// Exactly the values the current u/[slug]/listings/[listingSlug]/page.tsx JSX
// reads from locals. `readyVideo` is the common shape returned by BOTH
// getReadyVideoForListing and getReadyVideoForListingInLanguage (the
// language-aware variant adds a `language` field the view never reads).
export interface ListingDetailPageData {
  agent: NonNullable<Awaited<ReturnType<typeof getPublicAgentProfile>>>;
  listing: PublicListing;
  photos: GalleryPhoto[];
  heroUrl: string | null;
  readyVideo: {
    id: string;
    masterR2Key: string | null;
    streamableUrl: string | null;
    createdAt: Date;
    publicSlug: string | null;
  } | null;
  videoMasterUrl: string | null;
  avatarUrl: string | null;
  listingUrlAbsolute: string;
  // BUSINESS WhatsApp E.164 (whatsapp_sessions workJid) or null. The view reads
  // only waUrl; waPhone travels separately because the JSON-LD telephone field
  // consumes it directly (mirrors AgentProfilePageData.waPhone) — do not strip.
  waPhone: string | null;
  waUrl: string | null;
  // Matches marketProfile.areaUnit (the @reeltor/listings MarketProfile type),
  // which is 'm2' | 'sqft' — the plan's interface guide said 'sqm' but the real
  // value the page passes to formatAreaUnit is 'm2'. Kept exact to preserve
  // formatAreaUnit's input contract.
  areaUnit: 'm2' | 'sqft';
  areaSymbol: 'm²' | 'ft²';
  isOwnerView: boolean;
  isAiVideo?: boolean;
  telegramUrl?: string | null;
  otherActiveListings?: OtherActiveListingItem[];
}

export async function loadListingDetailPage(args: {
  slug: string;
  listingSlug: string;
  // The full app URL locale (es-AR | en | pt-BR), not the short ChatLocale —
  // the routes pass `locale` straight through. The demo per-locale video lookup
  // normalizes it via toChatLocale; every other use (e.g. the listingUrl build)
  // correctly wants the full locale.
  locale: string;
  includeDemo: boolean;
  // Owner-view detection used to skip inflating the agent's own analytics in
  // the RSC. The public /u listing page is ISR and always passes null; the
  // client ViewTracker probes /api/session-status instead. Demo also passes
  // null (and ListingDetailView sets skip so the track API is never hit).
  sessionUserId?: string | null;
  // The WhatsApp CTA deep link embeds a translated prefill message
  // (publicSite.waCta.prefillListing). The translation function lives in the
  // route (server component), so it is threaded in here to keep the built
  // `waUrl` byte-identical to the old inline page. The value-bag type mirrors
  // next-intl's Translator signature so the route's getTranslations() result
  // assigns without a cast.
  tPublic: (key: string, vars?: Record<string, string | number | Date>) => string;
}): Promise<{ kind: 'notFound' } | { kind: 'ok'; data: ListingDetailPageData }> {
  const { slug, listingSlug, locale, includeDemo, sessionUserId, tPublic } = args;

  // includeDemo is the ONLY data-source difference from the real /u listing
  // detail page: the demo showcase pulls isDemo listings/photos via the
  // demo-scoped queries (the demo agent resolves through getPublicAgentProfile
  // unchanged).
  const [agent, listing, rawPhotos] = await Promise.all([
    getPublicAgentProfile(slug),
    includeDemo
      ? getDemoListingBySlug(slug, listingSlug)
      : getListingPublicBySlug(slug, listingSlug),
    includeDemo
      ? listDemoListingPhotos(slug, listingSlug)
      : listPublicListingPhotos(slug, listingSlug),
  ]);
  if (!agent || !listing) return { kind: 'notFound' };

  // Demo detail: overlay catalogue copy for the request locale (title, address,
  // description, amenities). Locale video is selected separately below.
  const localizedListing = includeDemo
    ? applyDemoListingLocaleCopy(listing, locale)
    : listing;

  // Kept for the shared loader payload. Public /u no longer threads a session
  // id (ISR); ViewTracker skips owners client-side. Demo ListingDetailView
  // sets skip so isDemo rows never hit the track endpoint.
  const isOwnerView = !!sessionUserId && sessionUserId === agent.userId;

  // Always through the resizing endpoint: originals are multi-MB and may carry
  // the GPS position of a hidden address.
  let photos: GalleryPhoto[] = rawPhotos.map((p) => ({
    id: p.id,
    url: publicPhotoUrl(listing.id, p.id, p.r2Key, 1600),
    thumbUrl: publicPhotoUrl(listing.id, p.id, p.r2Key, 160),
    heroSrcSet: publicPhotoSrcSet(listing.id, p.id, p.r2Key),
    caption: p.caption,
    roomTag: p.roomTag,
    isAiEnhanced: p.isAiEnhanced,
  }));

  // Demo detail: DB photo rows can be empty while catalogue assets remain on
  // the public CDN. Fall back so the flagship showcase never ships without a
  // gallery (live production failure observed 2026-07-23).
  if (includeDemo && photos.length === 0) {
    photos = demoCataloguePhotos(listingSlug).map((p) => ({
      id: p.id,
      url: demoCataloguePublicUrl(p.r2Key),
      thumbUrl: publicPhotoUrl(listing.id, p.id, p.r2Key, 160),
      heroSrcSet: publicPhotoSrcSet(listing.id, p.id, p.r2Key),
      caption: p.caption,
      roomTag: p.roomTag,
      isAiEnhanced: p.isAiEnhanced,
    }));
  }

  // Preload the LCP image — the gallery hero (first photo). The view calls
  // ReactDOM.preload(heroUrl) during render; the raw URL travels here.
  const heroUrl = photos[0]?.url ?? null;

  // Query latest ready video for this listing. The demo showcase serves the
  // buyer's locale (one ready row per language); the real page reads the
  // single (often null-language) video via the any-language tail.
  let readyVideo = includeDemo
    ? await getReadyVideoForListingInLanguage(listing.id, toChatLocale(locale))
    : await getReadyVideoForListing(listing.id);
  let videoMasterUrl: string | null = null;
  if (readyVideo?.masterR2Key && !readyVideo.streamableUrl) {
    try {
      videoMasterUrl = await publicDownload(readyVideo.masterR2Key, 3600);
    } catch {
      videoMasterUrl = null;
    }
  }

  // Demo detail: when no ready video row (or master URL failed), serve the
  // pre-rendered catalogue mp4 for the buyer's language from public R2.
  if (includeDemo && !readyVideo?.streamableUrl && !videoMasterUrl) {
    const catalogueVideo = demoCatalogueVideo(listingSlug, toChatLocale(locale));
    if (catalogueVideo) {
      readyVideo = {
        id: `demo-catalogue-video-${listingSlug}`,
        masterR2Key: catalogueVideo.r2Key,
        streamableUrl: null,
        createdAt: new Date(0),
        publicSlug: null,
      };
      videoMasterUrl = demoCataloguePublicUrl(catalogueVideo.r2Key);
    }
  }

  // Presign agent avatar for JSON-LD structured data
  let avatarUrl: string | null = null;
  if (agent.avatarR2Key) {
    try {
      avatarUrl = await publicDownload(agent.avatarR2Key, 3600);
    } catch {
      avatarUrl = null;
    }
  }
  avatarUrl = resolveDemoAvatarUrl(avatarUrl, includeDemo, publicHostName());

  // Absolute public URLs. Demo listings only resolve under /demo/[slug]
  // (isDemo rows are excluded from /u/... public queries — embedding the /u
  // path produced dead WhatsApp/JSON-LD links on the live showcase).
  const listingUrlAbsolute = includeDemo
    ? demoListingCanonicalUrl(publicHostName(), listingSlug)
    : `${publicProfileUrlAbsolute(slug)}/listings/${listingSlug}`;

  // WhatsApp deep-link CTA (Track 10): wa.me handoff with listing context
  // baked into the first message. We route buyers to the agent's BUSINESS
  // WhatsApp (the AI's paired number, from whatsapp_sessions workJid) — never
  // the personal line. Mirrors getListingByPublicSlug. We still read the
  // workspace-default market from the profile in the same query.
  const [agentRow] = await db
    .select({ market: agentProfile.market })
    .from(agentProfile)
    .where(eq(agentProfile.userId, agent.userId));
  const { publicE164: waPhone } = await loadWhatsappPairing(agent.userId);
  const workspaceMarket = (agentRow?.market as MarketCode | null | undefined) ?? null;
  const marketProfile = getMarketProfile(
    resolveMarket(listing.market as MarketCode | null, workspaceMarket),
  );
  const areaUnit = marketProfile.areaUnit;
  // Area-unit symbol for the per-area price stat (m² for AR/BR, ft² for US/UAE).
  const areaSymbol: 'm²' | 'ft²' = areaUnit === 'sqft' ? 'ft²' : 'm²';
  const listingAddress = publicListingTitle(localizedListing, locale);
  // Locale-prefixed path for human-facing WA prefill (matches shareable demo URL).
  const listingUrl = includeDemo
    ? demoListingShareUrl(publicHostName(), locale, listingSlug)
    : `${publicOrigin()}/${locale}/u/${slug}/listings/${listingSlug}`;
  const waUrl = waPhone
    ? buildWaUrl({
        phoneE164: waPhone,
        message: tPublic('waCta.prefillListing', {
          agent: agent.displayName,
          address: listingAddress,
          // KB-1: machine-parseable anchor — the runner extracts [#slug] from
          // the buyer's opening message to anchor the conversation to this
          // exact listing instead of guessing.
          url: listingUrl,
          slug: listingSlug,
        }),
      })
    : null;

  const [isAiVideo, telegramUsername, otherActiveListings] = await Promise.all([
    readyVideo ? resolveIsAiVideo(readyVideo) : Promise.resolve(false),
    includeDemo ? Promise.resolve(null) : telegramBotOf(slug),
    includeDemo
      ? Promise.resolve([])
      : loadOtherActiveListings({
          agentSlug: slug,
          excludeListingId: listing.id,
          limit: 3,
          agentMarket: workspaceMarket,
          locale,
        }),
  ]);
  const telegramUrl = telegramUsername
    ? buildTelegramDeepLink(telegramUsername, listingSlug)
    : null;

  return {
    kind: 'ok',
    data: {
      agent,
      listing: localizedListing,
      photos,
      heroUrl,
      readyVideo,
      videoMasterUrl,
      avatarUrl,
      listingUrlAbsolute,
      waPhone,
      waUrl,
      areaUnit,
      areaSymbol,
      isOwnerView,
      isAiVideo,
      telegramUrl,
      otherActiveListings,
    },
  };
}
