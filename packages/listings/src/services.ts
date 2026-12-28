import { randomBytes } from 'node:crypto';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  actorRecordPredicate,
  aggregateRecordPredicate,
  db,
  listings,
  listingPhotos,
  agentProfile,
  users,
  videos,
  videoEvents,
  loadWhatsappPairing,
  lockWorkspaceTransition,
  resolveWorkspaceScope,
  workspaceOrgId,
  WorkspaceMutationViewerError,
  schedulingSettings,
  type WorkspaceScope,
} from '@reeltor/db';
import type {
  BrandPalette,
  FieldVisibility,
  Listing,
  NewListing,
} from '@reeltor/db';
import { publicListingTitle } from './public-title';
import { doorNumbersInTitle, namesStreet } from './address-in-title';
import { nextDisambiguatedSlug, slugify } from './slugify';
import {
  DEFAULT_FIELD_VISIBILITY,
  isFieldPublic,
  isPublicListingVisible,
  publicListingVisibleSql,
  PUBLISHABLE_STATUSES,
  PUBLIC_FIELDS,
  type PublicFieldName,
} from './visibility';
import type { MarketCode } from './markets';

export type ListingStatus =
  | 'draft'
  | 'active'
  | 'pending'
  | 'sold'
  | 'rented'
  | 'held';

export interface ListingDraft {
  title: string | null; // the agent's name for it; also seeds the slug on create
  slug?: string;
  status?: ListingStatus;
  addressFull: string;
  addressPublicPart?: string | null;
  priceCents?: number | null;
  currency?: string;
  beds?: number | null;
  baths?: number | null;
  m2?: number | null;
  amenities?: string[];
  descriptionLong?: string | null;
  notes?: string | null;
  fieldVisibility?: FieldVisibility;
  operationType?: 'sale' | 'rent' | 'temporary' | null;
  m2Covered?: number | null;
  market?: MarketCode | null;
  fees?: import('@reeltor/db').ListingFee[];
  propertyType?:
    | 'apartment'
    | 'house'
    | 'ph'
    | 'land'
    | 'office'
    | 'commercial'
    | 'warehouse'
    | null;
  neighborhood?: string | null;
  parkingSpots?: number | null;
  floor?: string | null;
  age?: string | null;
  orientation?: string | null;
  disposition?: string | null;
  lat?: number | null;
  lng?: number | null;
  acceptsViewings?: boolean;
  isPublished?: boolean;
}

export interface PublicListing {
  id: string;
  slug: string;
  status: ListingStatus;
  acceptsViewings: boolean;
  addressFull: string | null;
  addressPublicPart: string | null;
  priceCents: number | null;
  currency: string | null;
  beds: number | null;
  baths: number | null;
  m2: number | null;
  operationType: 'sale' | 'rent' | 'temporary' | null;
  propertyType: string | null;
  neighborhood: string | null;
  m2Covered: number | null;
  market: MarketCode | null;
  fees: import('@reeltor/db').ListingFee[];
  parkingSpots: number | null;
  floor: string | null;
  age: string | null;
  orientation: string | null;
  disposition: string | null;
  publicSlug: string | null;
  amenities: string[] | null;
  descriptionLong: string | null;
  // Map pin is gated purely on presence — agents who don't want a pin
  // simply leave the coordinates blank. No fieldVisibility toggle.
  lat: number | null;
  lng: number | null;
}

export interface PublicListingFull extends PublicListing {
  agentSlug: string;
  agentDisplayName: string;
  agentBio: string | null;
  agentSpecialty: string | null;
  agentCity: string | null;
  agentAvatarR2Key: string | null;
  agentPalette: BrandPalette | null;
  agentWhatsappE164: string | null;
  // Wave 5b — public trust signals from the agent profile.
  agentLicenseNumber: string | null;
  agentAreasServed: string[];
  agentInstagram: string | null;
  agentTiktok: string | null;
  agentBusinessHours: string | null;
  agentTimezone: string | null;
  // Workspace default market — fallback for resolving area-unit/currency when a
  // listing has no per-listing market set.
  agentMarket: MarketCode | null;
  agentWebChatAiEnabled: boolean;
}

/**
 * Per-listing booking switch at creation time.
 *
 * schema.ts documents `listings.accepts_viewings` as "defaults from
 * scheduling_settings.bookingsEnabledDefault at creation time", but the column
 * default is `false` and nothing ever read the setting, so every listing an
 * agent created silently refused bookings. `undefined` settings (no
 * scheduling_settings row yet) resolve to `true`, matching
 * DEFAULT_SETTINGS.bookingsEnabledDefault in compute-open-slots.ts:19 and the
 * column default in scheduling_settings.
 *
 * This is safe on a live system: a listing must additionally be published and
 * publicly serveable, and computeOpenSlots returns [] for an agent with no
 * availability_windows, so agents who never configured hours see no change.
 */
export function resolveAcceptsViewings(
  draftValue: boolean | undefined,
  workspaceDefault: boolean | undefined,
): boolean {
  if (draftValue !== undefined) return draftValue;
  return workspaceDefault ?? true;
}

type NamedPlace = Pick<
  ListingDraft,
  | 'addressFull'
  | 'addressPublicPart'
  | 'neighborhood'
  | 'propertyType'
  | 'market'
  | 'fieldVisibility'
>;

/** Whether `text` tells an address the agent keeps hidden. */
function givesAwayAddress(text: string, place: NamedPlace): boolean {
  if (isFieldPublic('addressFull', place.fieldVisibility)) return false;
  const full = place.addressFull ?? '';
  const publicPart = place.addressPublicPart ?? '';
  // With the short address hidden too, the street alone is already too much.
  if (!isFieldPublic('addressPublicPart', place.fieldVisibility)) {
    return [full, publicPart].some((address) => namesStreet(text, address));
  }
  return (
    (slugify(text) === slugify(full) && slugify(text) !== slugify(publicPart)) ||
    doorNumbersInTitle(text, full).some(
      (n) => !doorNumbersInTitle(text, publicPart).includes(n),
    )
  );
}

/** What the agent shows of the listing, as text for its web address. */
function publicSlugLabel(place: NamedPlace): string {
  const shown = (field: 'addressPublicPart' | 'neighborhood' | 'propertyType') =>
    isFieldPublic(field, place.fieldVisibility) ? (place[field] ?? null) : null;
  const locale = { AR: 'es', ES: 'es', MX: 'es', BR: 'pt' }[
    place.market as string
  ];
  return publicListingTitle(
    {
      addressPublicPart: shown('addressPublicPart'),
      neighborhood: shown('neighborhood'),
      propertyType: shown('propertyType'),
    },
    locale,
  );
}

/**
 * Text the listing's web address is made from: the agent's title, unless it
 * gives away an address the agent keeps hidden.
 */
function slugSource(draft: ListingDraft): string {
  const title = draft.title ?? '';
  return givesAwayAddress(title, draft) ? publicSlugLabel(draft) : title;
}

const baseSlugOf = (place: NamedPlace) =>
  slugify(publicSlugLabel(place)) || 'listing';

/** Whether a slug made before (or despite) the hiding tells the hidden address. */
export function slugGivesAwayAddress(
  slug: string,
  listing: NamedPlace,
): boolean {
  const base = baseSlugOf(listing);
  // A new one would read the same: the neighborhood may share the street's name.
  const oldBase = slugify(withoutAccented(publicSlugLabel(listing)));
  if (base.startsWith(slug) || oldBase.startsWith(slug)) return false;
  if (slug.startsWith(`${base}-`) && /^\d{1,2}$/.test(slug.slice(base.length + 1)))
    return false;
  // "Paulista, 1.578" became "paulista-1-578".
  const joined = slug.replace(/(?<!\d)(\d{1,3})-(?=\d{3}(?!\d))/g, '$1');
  const spellings = [listing, spelled(listing, withoutAccented), spelled(listing, asSlugified)];
  return [slug, joined].some((s) =>
    spellings.some((place) => givesAwayAddress(s.replaceAll('-', ' '), place)),
  );
}

// Slugs only hold a-z and 0-9. Video links used to lose accented letters
// ("Córdoba" became "c-rdoba"), and slugify still loses those that are more than
// a letter with an accent ("Łódź" becomes "odz").
const withoutAccented = (text: string) => text.replace(/[^\x00-\x7F]+/g, ' ');
const asSlugified = (text: string) =>
  withoutAccented(text.normalize('NFKD').replace(/[\u0300-\u036f]/g, ''));
const spelled = (place: NamedPlace, spell: (text: string) => string): NamedPlace => ({
  ...place,
  addressFull: spell(place.addressFull ?? ''),
  addressPublicPart: spell(place.addressPublicPart ?? ''),
});

const VIDEO_SLUG_SUFFIX = /-[0-9a-f]{16}$/;

/** Says nothing about the home: the agent may hide any of it later. */
export function newVideoSlug(): string {
  return `video-${randomBytes(8).toString('hex')}`;
}

const NEUTRAL_VIDEO_SLUG = /^video-[0-9a-f]{16}$/;

/** The same for a video's slug, which ends in a random part. */
export function videoSlugGivesAwayAddress(
  slug: string,
  listing: NamedPlace,
): boolean {
  if (NEUTRAL_VIDEO_SLUG.test(slug)) return false;
  return slugGivesAwayAddress(slug.replace(VIDEO_SLUG_SUFFIX, ''), listing);
}

export async function createListing(
  userId: string,
  draft: ListingDraft,
): Promise<Listing> {
  // A title with no Latin letters or digits ("شقة في دبي") slugifies to nothing;
  // it is still a valid title, so fall back to a generic, disambiguated base.
  const source = slugSource(draft);
  const baseSlug = draft.slug
    ? slugify(draft.slug)
    : slugify(source) || (/[\p{L}\p{N}]/u.test(source) ? 'listing' : '');
  if (baseSlug.length === 0) {
    throw new Error('Could not derive a slug from the title');
  }

  // Bounded retry: the publicSlug global unique index can collide when two
  // same-base-title creates race. Each attempt gets a fresh transaction because
  // Postgres aborts the current transaction after a unique violation. The
  // workspace transition lock is acquired before scope resolution and held
  // through INSERT, so Personal -> Team creation serializes on either side of
  // this root write instead of leaving a late Personal listing behind.
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        await lockWorkspaceTransition(tx, userId);
        const scope = await resolveWorkspaceScope(userId, tx);
        if (scope.kind === 'organization' && scope.role === 'viewer') {
          throw new WorkspaceMutationViewerError();
        }
        const identityPredicate =
          scope.kind === 'personal'
            ? actorRecordPredicate(scope, listings)
            : eq(listings.orgId, scope.orgId);
        const existingUser = await tx
          .select({ slug: listings.slug })
          .from(listings)
          .where(identityPredicate);
        const existingPublic = await tx
          .select({ publicSlug: listings.publicSlug })
          .from(listings)
          .where(sql`${listings.publicSlug} IS NOT NULL`);
        const slugs = new Set(existingUser.map((r) => r.slug));
        const publicSlugs = new Set(existingPublic.map((r) => r.publicSlug!));
        const slug = draft.slug
          ? baseSlug
          : nextDisambiguatedSlug(baseSlug, slugs);
        const publicSlug =
          attempt >= 3
            ? `${baseSlug}-${Math.random().toString(36).slice(2, 8)}`
            : nextDisambiguatedSlug(baseSlug, publicSlugs);

        const [scheduling] = await tx
          .select({ bookingsEnabledDefault: schedulingSettings.bookingsEnabledDefault })
          .from(schedulingSettings)
          .where(eq(schedulingSettings.userId, userId))
          .limit(1);

        const status = draft.status ?? 'active';
        const publishNow = Boolean(draft.isPublished && status === 'active');
        const values: NewListing = {
          userId,
          orgId: workspaceOrgId(scope),
          title: draft.title?.trim() || null,
          slug,
          publicSlug,
          // Default Active so inventory is immediately usable by the WhatsApp AI
          // (listing-anchor only surfaces status='active'). Callers can still pass
          // 'draft' for work-in-progress. Matches the web create form default.
          status,
          isPublished: publishNow,
          publishedAt: publishNow ? new Date() : null,
          addressFull: draft.addressFull,
          addressPublicPart: draft.addressPublicPart ?? null,
          priceCents: draft.priceCents ?? null,
          currency: draft.currency ?? 'USD',
          beds: draft.beds ?? null,
          baths: draft.baths ?? null,
          m2: draft.m2 ?? null,
          operationType: draft.operationType ?? null,
          m2Covered: draft.m2Covered ?? null,
          market: draft.market ?? null,
          fees: draft.fees ?? [],
          propertyType: draft.propertyType ?? null,
          neighborhood: draft.neighborhood ?? null,
          parkingSpots: draft.parkingSpots ?? null,
          floor: draft.floor ?? null,
          age: draft.age ?? null,
          orientation: draft.orientation ?? null,
          disposition: draft.disposition ?? null,
          amenities: draft.amenities ?? [],
          descriptionLong: draft.descriptionLong ?? null,
          notes: draft.notes ?? null,
          fieldVisibility: draft.fieldVisibility ?? {},
          lat: draft.lat ?? null,
          lng: draft.lng ?? null,
          acceptsViewings: resolveAcceptsViewings(
            draft.acceptsViewings,
            scheduling?.bookingsEnabledDefault,
          ),
        };
        const [row] = await tx.insert(listings).values(values).returning();
        if (!row) throw new Error('failed to insert listing');
        return row;
      });
    } catch (err) {
      if (attempt >= 3 || !isPublicSlugUniqueViolation(err)) throw err;
    }
  }
}

function isPublicSlugUniqueViolation(err: unknown): boolean {
  let current = err;
  for (let depth = 0; depth < 4; depth++) {
    if (!current || typeof current !== 'object') return false;
    const e = current as {
      code?: string;
      constraint_name?: string;
      message?: string;
      cause?: unknown;
    };
    if (
      e.code === '23505' &&
      (e.constraint_name === 'listings_public_slug_unique' ||
        (typeof e.message === 'string' &&
          e.message.includes('listings_public_slug_unique')))
    ) {
      return true;
    }
    current = e.cause;
  }
  return false;
}

export async function updateListing(
  userId: string,
  listingId: string,
  patch: Partial<ListingDraft>,
): Promise<Listing> {
  const updates: Partial<NewListing> & { updatedAt: Date } = {
    updatedAt: new Date(),
  };
  if (patch.status !== undefined) updates.status = patch.status;
  if (patch.title !== undefined) updates.title = patch.title?.trim() || null;
  if (patch.addressFull !== undefined) updates.addressFull = patch.addressFull;
  if (patch.addressPublicPart !== undefined)
    updates.addressPublicPart = patch.addressPublicPart;
  if (patch.priceCents !== undefined) updates.priceCents = patch.priceCents;
  if (patch.currency !== undefined) updates.currency = patch.currency;
  if (patch.beds !== undefined) updates.beds = patch.beds;
  if (patch.baths !== undefined) updates.baths = patch.baths;
  if (patch.m2 !== undefined) updates.m2 = patch.m2;
  if (patch.operationType !== undefined)
    updates.operationType = patch.operationType;
  if (patch.m2Covered !== undefined) updates.m2Covered = patch.m2Covered;
  if (patch.market !== undefined) updates.market = patch.market;
  if (patch.fees !== undefined) updates.fees = patch.fees;
  if (patch.propertyType !== undefined)
    updates.propertyType = patch.propertyType;
  if (patch.neighborhood !== undefined)
    updates.neighborhood = patch.neighborhood;
  if (patch.parkingSpots !== undefined)
    updates.parkingSpots = patch.parkingSpots;
  if (patch.floor !== undefined) updates.floor = patch.floor;
  if (patch.age !== undefined) updates.age = patch.age;
  if (patch.orientation !== undefined) updates.orientation = patch.orientation;
  if (patch.disposition !== undefined) updates.disposition = patch.disposition;
  if (patch.amenities !== undefined) updates.amenities = patch.amenities;
  if (patch.descriptionLong !== undefined)
    updates.descriptionLong = patch.descriptionLong;
  if (patch.notes !== undefined) updates.notes = patch.notes;
  if (patch.fieldVisibility !== undefined)
    updates.fieldVisibility = patch.fieldVisibility;
  if (patch.lat !== undefined) updates.lat = patch.lat;
  if (patch.lng !== undefined) updates.lng = patch.lng;
  if (patch.acceptsViewings !== undefined)
    updates.acceptsViewings = patch.acceptsViewings;

  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const scope = await resolveWorkspaceScope(userId, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    const [row] = await tx
      .update(listings)
      .set(updates)
      .where(
        and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
      )
      .returning();
    if (!row) {
      throw new Error('listing not found or not owned by user');
    }
    return row;
  });
}

/**
 * Replaces every slug of the listing that tells the hidden address: the public
 * one, the workspace one (public too, in `/u/<agent>/listings/` and the WhatsApp
 * reference) and, while the address is hidden, all those of its videos that are
 * not random. The old links stop working.
 */
export async function renewPublicSlug(
  userId: string,
  listingId: string,
): Promise<{ before: Listing; after: Listing; videoSlugs: string[] }> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await db.transaction(async (tx) => {
        await lockWorkspaceTransition(tx, userId);
        const scope = await resolveWorkspaceScope(userId, tx);
        if (scope.kind === 'organization' && scope.role === 'viewer') {
          throw new WorkspaceMutationViewerError();
        }
        const owned = and(
          eq(listings.id, listingId),
          actorRecordPredicate(scope, listings),
        );
        const [before] = await tx.select().from(listings).where(owned).for('update');
        if (!before) throw new Error('listing not found');
        const base = baseSlugOf(before);
        const publicRows = await tx
          .select({ slug: listings.publicSlug })
          .from(listings)
          .where(sql`${listings.publicSlug} IS NOT NULL`);
        const updates: Partial<NewListing> = { updatedAt: new Date() };
        if (before.publicSlug && slugGivesAwayAddress(before.publicSlug, before)) {
          updates.publicSlug =
            attempt >= 3
              ? `${base}-${Math.random().toString(36).slice(2, 8)}`
              : nextDisambiguatedSlug(base, new Set(publicRows.map((r) => r.slug!)));
        }
        if (slugGivesAwayAddress(before.slug, before)) {
          const workspaceRows = await tx
            .select({ slug: listings.slug })
            .from(listings)
            .where(
              before.orgId === null
                ? and(eq(listings.userId, before.userId), sql`${listings.orgId} IS NULL`)
                : eq(listings.orgId, before.orgId),
            );
          updates.slug = nextDisambiguatedSlug(
            base,
            new Set(workspaceRows.map((r) => r.slug)),
          );
        }
        const [after] = await tx
          .update(listings)
          .set(updates)
          .where(owned)
          .returning();
        if (!after) throw new Error('listing not found');
        const videoRows = await tx
          .select({ id: videos.id, slug: videos.publicSlug })
          .from(videos)
          .where(eq(videos.listingId, listingId));
        const hidden = !isFieldPublic('addressFull', before.fieldVisibility);
        const videoSlugs = videoRows.flatMap((v) => v.slug ?? []);
        for (const video of videoRows) {
          // Any slug made from an address goes, not only those we can recognise.
          if (!hidden || !video.slug || NEUTRAL_VIDEO_SLUG.test(video.slug)) continue;
          const slug = newVideoSlug();
          await tx.update(videos).set({ publicSlug: slug }).where(eq(videos.id, video.id));
          videoSlugs.push(slug);
        }
        return { before, after, videoSlugs };
      });
    } catch (err) {
      if (attempt >= 3 || !isPublicSlugUniqueViolation(err)) throw err;
    }
  }
}

export async function setFieldVisibility(
  userId: string,
  listingId: string,
  field: PublicFieldName,
  visibility: 'public' | 'private',
): Promise<Listing> {
  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, userId);
    const scope = await resolveWorkspaceScope(userId, tx);
    if (scope.kind === 'organization' && scope.role === 'viewer') {
      throw new WorkspaceMutationViewerError();
    }
    const [current] = await tx
      .select({ fv: listings.fieldVisibility })
      .from(listings)
      .where(
        and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
      )
      .for('update');
    if (!current) throw new Error('listing not found');
    const fv: FieldVisibility = { ...(current.fv ?? {}) };
    fv[field] = visibility;
    const [row] = await tx
      .update(listings)
      .set({ fieldVisibility: fv, updatedAt: new Date() })
      .where(
        and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
      )
      .returning();
    if (!row) throw new Error('listing not found');
    return row;
  });
}

export async function listListingsForAgent(userId: string): Promise<Listing[]> {
  const scope = await resolveWorkspaceScope(userId);
  return db
    .select()
    .from(listings)
    .where(actorRecordPredicate(scope, listings))
    .orderBy(desc(listings.createdAt));
}

export async function getListingPrivate(
  userId: string,
  listingId: string,
): Promise<Listing | null> {
  const scope = await resolveWorkspaceScope(userId);
  const [row] = await db
    .select()
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    );
  return row ?? null;
}

/**
 * Scope-aware variant of listListingsForAgent. Manager/viewer Team reads span
 * the immutable org scope; agents and Personal workspaces remain actor-scoped.
 * This is a READ path only; it never mutates.
 *
 * Seeded fixtures are excluded: onboarding stamps exactly one `is_sample`
 * listing per user so a solo dashboard is never empty, and demo-account content
 * is `is_demo`. Neither is real team inventory, so surfacing them here would
 * inflate the company roster and count by one demo row per member. We still keep
 * every real status (drafts/pending/sold/rented) so a manager sees colleagues'
 * work in progress, so we do NOT reuse excludeSamplesAndDrafts (which also drops
 * unpublished/non-active rows).
 */
export async function listListingsForUsers(
  scope: WorkspaceScope,
): Promise<Listing[]> {
  return db
    .select()
    .from(listings)
    .where(
      and(
        aggregateRecordPredicate(scope, listings),
        eq(listings.isSample, false),
        eq(listings.isDemo, false),
      ),
    )
    .orderBy(desc(listings.createdAt));
}

/**
 * Company-visible detail read. The supplied immutable scope controls whether
 * the actor can read the Team aggregate (manager/viewer) or only assigned rows
 * (agent/Personal). Cross-org ids return null and map to notFound(). Seeded
 * `is_sample`/`is_demo` fixtures are excluded to match listListingsForUsers, so
 * a sample id cannot open as a company listing even if guessed.
 */
export async function getListingForViewers(
  scope: WorkspaceScope,
  listingId: string,
): Promise<Listing | null> {
  const [row] = await db
    .select()
    .from(listings)
    .where(
      and(
        eq(listings.id, listingId),
        aggregateRecordPredicate(scope, listings),
        eq(listings.isSample, false),
        eq(listings.isDemo, false),
      ),
    );
  return row ?? null;
}

/**
 * Cover photo (lowest orderIndex) per listing, keyed by listing id.
 * Used by the listings index to render a thumbnail without N queries.
 * Listings with no photos are simply absent from the result; an empty
 * input returns an empty map. Caller presigns the r2Key to a URL.
 */
export async function getCoverPhotos(
  listingIds: string[],
): Promise<Record<string, string>> {
  if (listingIds.length === 0) return {};
  const rows = await db
    .select({
      listingId: listingPhotos.listingId,
      // Prefer the touched-up render when one exists, matching the photo the
      // public gallery shows; fall back to the original upload.
      r2Key: sql<string>`coalesce(${listingPhotos.touchedUpR2Key}, ${listingPhotos.r2Key})`,
    })
    .from(listingPhotos)
    .where(inArray(listingPhotos.listingId, listingIds))
    .orderBy(listingPhotos.listingId, asc(listingPhotos.orderIndex));
  const cover: Record<string, string> = {};
  for (const row of rows) {
    // Rows arrive ordered by (listingId, orderIndex); first per listing wins.
    if (!(row.listingId in cover)) cover[row.listingId] = row.r2Key;
  }
  return cover;
}

export interface ListingPhotoSummary {
  r2Key: string;
  photoCount: number;
}

/**
 * Bulk fetch the cover r2Key + public photo count per listing in one query.
 * Used by public agent profile pages to avoid N+1 per-listing lookups.
 */
export async function getListingPhotoSummaries(
  listingIds: string[],
  opts: { publicOnly?: boolean } = {},
): Promise<Record<string, ListingPhotoSummary>> {
  if (listingIds.length === 0) return {};
  const conditions = [inArray(listingPhotos.listingId, listingIds)];
  if (opts.publicOnly) {
    conditions.push(eq(listingPhotos.isPublic, true));
  }
  const rows = await db
    .select({
      listingId: listingPhotos.listingId,
      r2Key: sql<string>`coalesce(${listingPhotos.touchedUpR2Key}, ${listingPhotos.r2Key})`,
    })
    .from(listingPhotos)
    .where(and(...conditions))
    .orderBy(listingPhotos.listingId, asc(listingPhotos.orderIndex));

  const counts = new Map<string, number>();
  const summaries: Record<string, ListingPhotoSummary> = {};
  for (const row of rows) {
    counts.set(row.listingId, (counts.get(row.listingId) ?? 0) + 1);
    if (!(row.listingId in summaries)) {
      summaries[row.listingId] = { r2Key: row.r2Key, photoCount: 0 };
    }
  }
  for (const [listingId, summary] of Object.entries(summaries)) {
    summary.photoCount = counts.get(listingId) ?? 0;
  }
  return summaries;
}

/**
 * What to call a listing in anything the buyer reads about their viewing. The
 * address goes out only once the visit is confirmed; before that, and after a
 * cancellation, the buyer gets what the public page shows. Null when that is
 * nothing: callers have their own "the property" wording.
 */
export function viewingLabelForBuyer(
  listing: Listing,
  confirmed: boolean,
  locale?: string | null,
): string | null {
  const address = listing.addressPublicPart?.trim();
  if (confirmed && address) return address;
  const shown = projectPublic(listing);
  return shown.addressPublicPart?.trim() || shown.neighborhood
    ? publicListingTitle(shown, locale)
    : null;
}

// Exported so the parallel public-video API route
// (apps/web/.../api/public/videos/[slug]) can apply the IDENTICAL per-field
// visibility projection to beds/baths/m2 instead of reading them from the
// frozen listingMeta JSON (M1 twin-surface leak).
export function projectPublic(listing: Listing): PublicListing {
  const fv = listing.fieldVisibility;
  // The map pin is an exact location, so it follows the address: an agent who
  // hides the address, or fills in none for the public, must not have the
  // building given away by the map. addressPublicPart defaults to public, so a
  // listing that has one still shows it. (addressFull itself defaults private.)
  const showPin =
    isFieldPublic('addressFull', fv) ||
    (isFieldPublic('addressPublicPart', fv) &&
      Boolean(listing.addressPublicPart?.trim()));
  const projected: PublicListing = {
    id: listing.id,
    slug: listing.slug,
    status: listing.status as ListingStatus,
    // acceptsViewings is not a field-visibility-gated field — it gates the
    // booking CTA on the public page so buyers know if scheduling is available.
    acceptsViewings: listing.acceptsViewings,
    addressFull: null,
    addressPublicPart: null,
    priceCents: null,
    currency: null,
    beds: null,
    baths: null,
    m2: null,
    operationType: null,
    propertyType: null,
    neighborhood: null,
    m2Covered: null,
    // Market is a rendering hint (which area unit / currency conventions to
    // use), not a visibility-gated field — always project it so public surfaces
    // format AR listings as m²/ARS rather than falling back to the US default.
    market: listing.market,
    fees: [] as import('@reeltor/db').ListingFee[],
    parkingSpots: null,
    floor: null,
    age: null,
    orientation: null,
    disposition: null,
    publicSlug: listing.publicSlug,
    amenities: null,
    descriptionLong: null,
    lat: showPin ? listing.lat : null,
    lng: showPin ? listing.lng : null,
  };
  for (const field of PUBLIC_FIELDS) {
    if (field === 'notes') continue;
    if (isFieldPublic(field, fv)) {
      switch (field) {
        case 'addressFull':
          projected.addressFull = listing.addressFull;
          break;
        case 'addressPublicPart':
          projected.addressPublicPart = listing.addressPublicPart;
          break;
        case 'priceCents':
          projected.priceCents = listing.priceCents;
          // A price without its currency reads as the wrong amount.
          projected.currency = listing.currency;
          break;
        case 'beds':
          projected.beds = listing.beds;
          break;
        case 'baths':
          projected.baths = listing.baths;
          break;
        case 'm2':
          projected.m2 = listing.m2;
          break;
        case 'operationType':
          projected.operationType = listing.operationType;
          break;
        case 'm2Covered':
          projected.m2Covered = listing.m2Covered;
          break;
        case 'fees':
          projected.fees = listing.fees;
          break;
        case 'propertyType':
          projected.propertyType = listing.propertyType;
          break;
        case 'neighborhood':
          projected.neighborhood = listing.neighborhood;
          break;
        case 'parkingSpots':
          projected.parkingSpots = listing.parkingSpots;
          break;
        case 'floor':
          projected.floor = listing.floor;
          break;
        case 'age':
          projected.age = listing.age;
          break;
        case 'orientation':
          projected.orientation = listing.orientation;
          break;
        case 'disposition':
          projected.disposition = listing.disposition;
          break;
        case 'amenities':
          projected.amenities = listing.amenities;
          break;
        case 'descriptionLong':
          projected.descriptionLong = listing.descriptionLong;
          break;
      }
    }
  }
  return projected;
}

export async function getListingPublicBySlug(
  agentSlug: string,
  listingSlug: string,
): Promise<PublicListing | null> {
  const rows = await db
    .select({ listing: listings, agent: agentProfile })
    .from(listings)
    .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
    .where(
      and(
        eq(agentProfile.slug, agentSlug),
        eq(listings.slug, listingSlug),
        publicListingVisibleSql(listings),
      ),
    );
  const visible = rows.filter((row) => isPublicListingVisible(row.listing));
  // Workspace slugs are unique only within Personal/Team scope. This legacy
  // public URL carries no scope, so fail closed when the same agent reused the
  // slug rather than choosing an arbitrary row and leaking cross-scope data.
  if (visible.length !== 1) return null;
  return projectPublic(visible[0]!.listing);
}

export async function listPublicListings(
  agentSlug: string,
): Promise<PublicListing[]> {
  const rows = await db
    .select({ listing: listings })
    .from(listings)
    .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
    .where(
      and(eq(agentProfile.slug, agentSlug), publicListingVisibleSql(listings)),
    )
    .orderBy(desc(listings.createdAt));
  return rows
    .filter((r) => isPublicListingVisible(r.listing))
    .map((r) => projectPublic(r.listing));
}

export interface PublicListingPhoto {
  id: string;
  r2Key: string;
  caption: string | null;
  roomTag: string | null;
  // D2 (AI-media disclosure): true when the rendered image is an AI-edited
  // touch-up (touchedUpR2Key IS NOT NULL) — the public UI badges it.
  isAiEnhanced: boolean;
}

// VIS-3 / BENCH-4 — public listing photos for the Compass/Airbnb-style
// gallery. Returns only photos flagged is_public, ordered by
// order_index so the photographer's intended sequence is preserved.
export async function listPublicListingPhotos(
  agentSlug: string,
  listingSlug: string,
): Promise<PublicListingPhoto[]> {
  const matches = await db
    .select({ id: listings.id })
    .from(listings)
    .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
    .where(
      and(
        eq(agentProfile.slug, agentSlug),
        eq(listings.slug, listingSlug),
        inArray(listings.status, [...PUBLISHABLE_STATUSES]),
        eq(listings.isPublished, true),
        eq(listings.isSample, false),
        eq(listings.isDemo, false),
      ),
    )
    .limit(2);
  if (matches.length !== 1) return [];
  return listPublicListingPhotosById(matches[0]!.id);
}

/**
 * Exact-listing variant for callers that have already resolved an immutable
 * public listing id (notably web chat). Unlike the legacy slug pair, this
 * cannot merge Personal and Team rows when an agent reuses a workspace slug.
 */
export async function listPublicListingPhotosById(
  listingId: string,
): Promise<PublicListingPhoto[]> {
  const rows = await db
    .select({ photo: listingPhotos })
    .from(listingPhotos)
    .innerJoin(listings, eq(listings.id, listingPhotos.listingId))
    .where(
      and(
        eq(listings.id, listingId),
        inArray(listings.status, [...PUBLISHABLE_STATUSES]),
        eq(listings.isPublished, true),
        eq(listings.isSample, false),
        eq(listings.isDemo, false),
        eq(listingPhotos.isPublic, true),
      ),
    )
    .orderBy(listingPhotos.orderIndex);
  return rows.map((r) => ({
    id: r.photo.id,
    r2Key: r.photo.touchedUpR2Key ?? r.photo.r2Key,
    caption: r.photo.caption,
    roomTag: r.photo.roomTag,
    isAiEnhanced: r.photo.touchedUpR2Key !== null,
  }));
}

// ───────────────────────────────────────────────────────────────────────────────
// Workstream C: /p/[slug] public listing page queries
// ───────────────────────────────────────────────────────────────────────────────

/**
 * The public listing CTA must reach the WhatsApp number the AI is paired on
 * (the runner's `workJid`), NOT the agent's personal number — otherwise buyer
 * messages bypass the AI entirely. Convert a JID-formatted WhatsApp address
 * (`5491145558821@s.whatsapp.net`, optionally with a `:device` suffix) to an
 * E.164 string, or null when it isn't a usable phone JID.
 */
export function workJidToE164(
  workJid: string | null | undefined,
): string | null {
  if (!workJid) return null;
  const local = workJid.split('@')[0]?.split(':')[0] ?? '';
  const digits = local.replace(/[^0-9]/g, '');
  if (digits.length < 6 || digits.length > 15) return null;
  return `+${digits}`;
}

export async function getListingByPublicSlug(
  publicSlug: string,
): Promise<PublicListingFull | null> {
  const [row] = await db
    .select({
      listing: listings,
      agent: agentProfile,
    })
    .from(listings)
    .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
    .where(
      and(
        eq(listings.publicSlug, publicSlug),
        publicListingVisibleSql(listings),
      ),
    );
  if (!row) return null;
  if (!isPublicListingVisible(row.listing)) return null;
  const projected = projectPublic(row.listing);
  return {
    ...projected,
    agentSlug: row.agent.slug,
    agentDisplayName: row.agent.displayName,
    agentBio: row.agent.bio,
    agentSpecialty: row.agent.specialty,
    agentCity: row.agent.city,
    agentAvatarR2Key: row.agent.avatarR2Key,
    agentPalette: row.agent.palette,
    // The AI's paired WhatsApp number (null when the agent hasn't connected),
    // so the public CTA routes buyers to the AI, not the personal line.
    agentWhatsappE164: (await loadWhatsappPairing(row.listing.userId)).publicE164,
    agentLicenseNumber: row.agent.licenseNumber,
    agentAreasServed: row.agent.areasServed,
    agentInstagram: row.agent.instagramHandle,
    agentTiktok: row.agent.tiktokHandle,
    agentBusinessHours: row.agent.businessHours,
    agentTimezone: row.agent.timezone,
    agentMarket: row.agent.market,
    agentWebChatAiEnabled: row.agent.webChatAiEnabled,
  };
}

export async function getReadyVideoForListing(listingId: string): Promise<{
  id: string;
  masterR2Key: string | null;
  streamableUrl: string | null;
  createdAt: Date;
  publicSlug: string | null;
} | null> {
  const [row] = await db
    .select({
      id: videos.id,
      masterR2Key: videos.outputMasterR2Key,
      streamableUrl: videos.outputStreamableUrl,
      createdAt: videos.createdAt,
      publicSlug: videos.publicSlug,
    })
    .from(videos)
    .where(and(eq(videos.listingId, listingId), eq(videos.status, 'ready')))
    .orderBy(desc(videos.createdAt))
    .limit(1);
  if (!row) return null;
  return {
    id: row.id,
    masterR2Key: row.masterR2Key,
    streamableUrl: row.streamableUrl,
    createdAt: row.createdAt,
    publicSlug: row.publicSlug,
  };
}

// Locale union — mirrors ChatLocale from @reeltor/conversation but declared
// locally to avoid a cross-package dependency (@reeltor/conversation is not a
// dep of @reeltor/listings).
type ChatLocale = 'es' | 'en' | 'pt';

/**
 * Locale-aware variant of getReadyVideoForListing. Picks the newest ready video
 * whose `language` matches `locale`; falls back to the newest 'es' video, then
 * to the newest ready video of any language. Demo listings carry one ready row
 * per language (es/en/pt), so `/demo` serves the buyer's locale. Real listings
 * with a single (often null-language) video resolve via the any-language tail.
 */
export async function getReadyVideoForListingInLanguage(
  listingId: string,
  locale: ChatLocale,
): Promise<{
  id: string;
  masterR2Key: string | null;
  streamableUrl: string | null;
  createdAt: Date;
  publicSlug: string | null;
  language: string | null;
} | null> {
  const rows = await db
    .select({
      id: videos.id,
      masterR2Key: videos.outputMasterR2Key,
      streamableUrl: videos.outputStreamableUrl,
      createdAt: videos.createdAt,
      publicSlug: videos.publicSlug,
      language: videos.language,
    })
    .from(videos)
    .where(and(eq(videos.listingId, listingId), eq(videos.status, 'ready')))
    .orderBy(desc(videos.createdAt));
  if (rows.length === 0) return null;
  const row =
    rows.find((r) => r.language === locale) ??
    rows.find((r) => r.language === 'es') ??
    rows[0];
  if (!row) return null;
  return {
    id: row.id,
    masterR2Key: row.masterR2Key,
    streamableUrl: row.streamableUrl,
    createdAt: row.createdAt,
    publicSlug: row.publicSlug,
    language: row.language,
  };
}

// Minimal projection of the `listingMeta` JSON column needed by the /v page.
// Declared locally instead of importing @reeltor/pipeline's ListingMeta so
// this package keeps zero dependency on the pipeline workspace.
interface VideoListingMeta {
  address?: string;
  price?: string;
  beds?: number;
  baths?: number;
  sqm?: number;
}

export interface PublicVideoBySlug {
  // Raw R2 keys / streamable URL — the caller (the /v page) presigns
  // masterR2Key / avatarR2Key via @reeltor/pipeline/r2 because this package
  // intentionally has no pipeline dependency.
  masterR2Key: string | null;
  streamableUrl: string | null;
  /**
   * When true the master is still held for accept-only billing and must not
   * be served publicly. Callers should treat masterR2Key as gated.
   */
  masterHeldForAcceptance?: boolean;
  avatarR2Key: string | null;
  // For VideoObject JSON-LD (uploadDate) and ISR-free render parity with /p.
  createdAt: Date;
  viewCount: number;
  listing: {
    address: string;
    price: string;
    // Visibility-gated: null when the agent marked the field private, so the /v
    // page renders them exactly as conditionally as /p (M1).
    beds: number | null;
    baths: number | null;
    sqm: number | null;
    priceCents: number | null;
    currency: string | null;
    // Visibility-gated operation type — the /v page gates the price-per-area
    // stat on `=== 'sale'` (same guard as /p) so rentals don't show a
    // nonsensical monthly-rent ÷ area "valuation".
    operationType: 'sale' | 'rent' | 'temporary' | null;
    publicSlug: string | null;
    /** Internal listing slug — the `[#slug]` WhatsApp prefill anchor. */
    slug: string | null;
    status: ListingStatus | null;
    acceptsViewings: boolean;
    // Listing's market (falls back to the agent workspace market) so the
    // page resolves the area unit without re-querying.
    market: MarketCode | null;
    agentMarket: MarketCode | null;
  };
  agent: {
    displayName: string;
    brandName: string | null;
    phone: string | null;
    palette: unknown;
    agentSlug: string | null;
  };
}

// Direct DB read for the public /v/<slug> video page. Replicates the
// /api/public/videos/[slug] route query so the page (generateMetadata + body,
// deduped via React cache()) reads the DB once instead of self-fetching its own
// HTTP API twice. The API route is kept for client components / external embeds.
export async function getPublicVideoBySlug(
  slug: string,
  locale?: string,
): Promise<PublicVideoBySlug | null> {
  const [video] = await db
    .select()
    .from(videos)
    .where(eq(videos.publicSlug, slug));

  if (!video || video.status !== 'ready') return null;

  const [owner] = await db
    .select()
    .from(users)
    .where(eq(users.id, video.userId));

  const [profile] = await db
    .select()
    .from(agentProfile)
    .where(eq(agentProfile.userId, video.userId));

  const { publicE164 } = await loadWhatsappPairing(video.userId);

  // Fetch the FULL listing row so the same field-visibility projection that
  // guards /p (projectPublic) also guards /v — older code selected a fixed set
  // of columns and read beds/baths/sqm straight from the frozen listingMeta
  // JSON, which bypassed the agent's per-field visibility settings (M1 leak).
  const listingRow = video.listingId
    ? ((
        await db
          .select()
          .from(listings)
          .where(eq(listings.id, video.listingId))
          .limit(1)
      )[0] ?? null)
    : null;

  // M1: a draft/held/sample/demo listing must not serve a public, indexable /v page.
  if (!listingRow || !isPublicListingVisible(listingRow)) return null;

  // Run the live listing through the public projection so visibility-gated
  // fields (beds/baths/m2/price/currency/...) are nulled exactly as on /p.
  // Market is a rendering hint and always projects.
  const projected = listingRow ? projectPublic(listingRow) : null;
  const [countRow] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(videoEvents)
    .where(
      and(
        eq(videoEvents.videoId, video.id),
        eq(videoEvents.event, 'page_view'),
      ),
    );

  const meta =
    (video.listingMeta as unknown as VideoListingMeta | null) ?? null;

  const publicMasterKey = video.outputMasterR2Key ?? null;
  const publicStreamable = video.outputStreamableUrl ?? null;

  return {
    masterR2Key: publicMasterKey,
    streamableUrl: publicStreamable,
    masterHeldForAcceptance: false,
    avatarR2Key: profile?.avatarR2Key ?? null,
    createdAt: video.createdAt,
    viewCount: countRow?.count ?? 0,
    listing: {
      // H2 (render-side): derive a public-safe title from the LIVE listing so
      // older video rows that froze the private full address into listingMeta
      // stop re-exposing it. When the listing is gone (e.g. deleted → listingId
      // set null) we CANNOT fall back to the frozen meta address — it can be a
      // raw private street address — so emit '' and let the page/OG substitute a
      // localized generic label (mirrors /api/public/videos/[slug]).
      //
      // M1: build the title from the PROJECTED listing — projectPublic() nulls
      // addressPublicPart/neighborhood/propertyType when the agent marks them
      // private, so feeding raw row values here would leak them in the /v <h1>
      // and OG card (the same twin-surface leak M1 closes for beds/baths/sqm).
      // A fully-private title falls back to the generic localized label.
      address: projected
        ? publicListingTitle(projected, locale)
        : '',
      // The price saved with the video may be gone from the listing by now.
      price: '',
      // Visibility-gated: source from the projection (null when the agent
      // marked the field private) — NOT from the frozen listingMeta snapshot.
      beds: projected?.beds ?? null,
      baths: projected?.baths ?? null,
      sqm: projected?.m2 ?? null,
      priceCents: projected?.priceCents ?? null,
      currency: projected?.currency ?? null,
      // Visibility-gated via the projection (null when the agent marked
      // operationType private) — the /v page gates price-per-area on === 'sale'.
      operationType: projected?.operationType ?? null,
      publicSlug: listingRow?.publicSlug ?? null,
      // Internal slug — the `[#slug]` anchor the wa-runner resolves a buyer's
      // opening WhatsApp message against. Not a secret (it is in /u/… URLs).
      slug: listingRow?.slug ?? null,
      status: (listingRow?.status as ListingStatus | null) ?? null,
      acceptsViewings: listingRow?.acceptsViewings === true,
      market: (listingRow?.market ?? null) as MarketCode | null,
      agentMarket: (profile?.market ?? null) as MarketCode | null,
    },
    agent: {
      displayName: profile?.displayName ?? owner?.brandName ?? '',
      brandName: owner?.brandName ?? null,
      phone: publicE164,
      palette: profile?.palette ?? null,
      agentSlug: profile?.slug ?? null,
    },
  };
}

export { DEFAULT_FIELD_VISIBILITY, PUBLIC_FIELDS };
export type { PublicFieldName };
