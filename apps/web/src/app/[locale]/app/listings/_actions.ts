'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import { ensureUserOrRedirect } from '@/lib/action-auth';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import {
  countActiveListings,
  isActiveListingStatus,
  listingCapDecision,
  settleActiveListingSlot,
} from '@/lib/listing-cap';
import {
  createListing as createListingService,
  setFieldVisibility as setFieldVisibilityService,
  updateListing as updateListingService,
  getListingPrivate,
  getAgentProfileByUserId,
  rankLeadsForListing,
  DEFAULT_MARKET,
  getMarketProfile,
  M2_TO_SQFT,
  type PublicFieldName,
  type MarketCode,
} from '@reeltor/listings';
import {
  recordMarketingEvent,
  type ListingImportPayload,
} from '@reeltor/db';
import { parseStringArray } from '@/lib/parse-string-array';
import type { Refusal } from '@/lib/use-save-form';
import { isOwnUploadKey } from '@/lib/r2-key-guard';
import { checkUploadedObjectSize } from '@/lib/upload-object-size';
import { loadImportForUser } from '@/lib/listing-import';
import { headObject } from '@reeltor/storage-notify/r2';
import { attachCreatedListingPhotos } from '@/lib/listing-photo-creation';
import { publishListing } from '@/lib/listing-publish';
import {
  matchFieldsChanged,
  refreshListingMatches,
} from '@/lib/lead-match-refresh';
// Pure money/fee helpers live in a sibling module: a 'use server' file may
// only export async functions, so synchronous helpers cannot live here.
import { halfSteps, priceToCents, nonNegativeInt, parseFees } from './_money';
import { locales } from '@reeltor/i18n';
import {
  cancelListingViewingsAndNotify,
  publicSlugsForListing,
} from '@/lib/cancel-listing-viewings';

const STATUSES = [
  'draft',
  'active',
  'pending',
  'sold',
  'rented',
  'held',
] as const;
const OPERATION_TYPES = ['sale', 'rent', 'temporary'] as const;
const PROPERTY_TYPES = [
  'apartment',
  'house',
  'ph',
  'land',
  'office',
  'commercial',
  'warehouse',
] as const;

function nullableString(value: FormDataEntryValue | null): string | null {
  if (value === null) return null;
  const s = String(value).trim();
  return s.length === 0 ? null : s;
}

function nullableInt(value: FormDataEntryValue | null): number | null {
  return nonNegativeInt(value == null ? null : String(value));
}

function nullableFloat(value: FormDataEntryValue | null): number | null {
  if (value === null) return null;
  const s = String(value).trim();
  if (s.length === 0) return null;
  // Optional leading minus for lat/lng; reject scientific notation / junk.
  if (!/^-?\d*\.?\d+$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// H7: area is ALWAYS stored in m² (the single source of truth — every public
// surface re-derives ft² from m² via formatAreaUnit). But the create/edit form
// labels the input "(ft²)" when the workspace/listing market uses imperial
// units (US / UAE / UK), so a value the agent typed as ft² must be converted
// to m² BEFORE persisting — otherwise it is stored verbatim as m² and shown
// publicly ×10.76 too large. Metric markets (AR/BR/MX/ES) pass through.
function areaInUnitToM2(
  value: FormDataEntryValue | null,
  market: MarketCode | null,
): number | null {
  const entered = nullableFloat(value);
  if (entered === null || entered < 0) return null;
  const imperial = getMarketProfile(market).areaUnit === 'sqft';
  const m2 = imperial ? entered / M2_TO_SQFT : entered;
  // Two decimals keep the ft² the agent typed; whole m² would lose up to 5 ft².
  return Math.round(m2 * 100) / 100;
}

// Coord parsing for CREATE: blank → null (no pin), a valid in-range number
// → that number, anything malformed/out-of-range → null. There's no prior
// value to protect on create, so dropping bad input to "no pin" is safe.
function coordOnCreate(
  value: FormDataEntryValue | null,
  min: number,
  max: number,
): number | null {
  const n = nullableFloat(value);
  if (n === null) return null;
  return n >= min && n <= max ? n : null;
}

// Coord parsing for UPDATE: an empty field → null (the agent cleared the
// pin), a valid in-range number → that number, but malformed/out-of-range
// input → undefined so updateListing SKIPS the column and the previously
// saved coordinate is preserved rather than silently erased.
function coordOnUpdate(
  value: FormDataEntryValue | null,
  min: number,
  max: number,
): number | null | undefined {
  if (value === null) return undefined;
  const s = String(value).trim();
  if (s.length === 0) return null;
  const n = Number(s);
  if (!Number.isFinite(n) || n < min || n > max) return undefined;
  return n;
}

// A latitude without a longitude (or vice-versa) is meaningless — the map
// pin needs both. If exactly one concrete coordinate is present, drop both.
function nullUnpairedCoords<
  T extends { lat?: number | null; lng?: number | null },
>(data: T): T {
  if (data.lat === undefined || data.lng === undefined) return data;
  if ((data.lat === null) !== (data.lng === null)) {
    data.lat = null;
    data.lng = null;
  }
  return data;
}

const createSchema = z.object({
  title: z.string().trim().min(1, 'title is required').max(200, 'title_too_long'),
  slug: z.string().optional(),
  status: z.enum(STATUSES).default('active'),
  addressFull: z.string().min(1, 'address is required'),
  addressPublicPart: z.string().nullable(),
  priceCents: z.number().int().nonnegative().nullable(),
  currency: z.string().default('USD'),
  market: z
    .enum(['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK'] as const)
    .nullable()
    .default(null),
  fees: z
    .array(
    z.object({
      key: z.string(),
      amountCents: z.number().int().nonnegative(),
      currency: z.string(),
      cadence: z.enum(['monthly', 'annual'] as const),
    }),
    )
    .default([]),
  beds: z.number().int().nonnegative().nullable(),
  baths: z.number().multipleOf(0.5).nonnegative().nullable(),
  m2: z.number().nonnegative().nullable(),
  m2Covered: z.number().nonnegative().nullable(),
  operationType: z.enum(OPERATION_TYPES).nullable().default(null),
  propertyType: z.enum(PROPERTY_TYPES).nullable().default(null),
  neighborhood: z.string().nullable(),
  parkingSpots: z.number().int().nonnegative().nullable(),
  floor: z.string().nullable(),
  age: z.string().nullable(),
  orientation: z.string().nullable(),
  disposition: z.string().nullable(),
  amenities: z.array(z.string()).default([]),
  descriptionLong: z.string().max(8000, 'description is too long').nullable(),
  notes: z.string().max(4000, 'notes are too long').nullable(),
  // Range is enforced in coordOnCreate / coordOnUpdate before parse (so we
  // can preserve a saved value on bad edit input instead of 500-ing); Zod
  // only asserts the shape here.
  lat: z.number().nullable(),
  lng: z.number().nullable(),
});

/**
 * Read-only (role 'viewer') team members cannot mutate an existing org listing.
 * Bounce back to the listing detail page with a typed error so the page can
 * render a translated read-only notice. No-op for solo users and manager/agent
 * members. Runs after the subscription gate, before any write.
 */
async function guardNotViewerOnListing(
  locale: string,
  listingId: string,
): Promise<void> {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      redirect(`/${locale}/app/listings/${listingId}?error=viewer_read_only`);
    }
    throw err;
  }
}

function refusedInput(err: unknown): Refusal {
  const issue = err instanceof z.ZodError ? err.issues[0] : undefined;
  return {
    error: issue?.message ?? 'invalid_input',
    errorField: String(issue?.path?.[0] ?? ''),
  };
}

/** Redirects once saved. A refused save returns, so the form keeps its values. */
export async function createListingAction(
  locale: string,
  importId: string | null,
  formData: FormData,
): Promise<Refusal | void> {
  const user = await ensureUserOrRedirect(locale);
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) return { error: 'viewer_read_only' };
    throw err;
  }

  const createMarket =
    (nullableString(formData.get('market')) as MarketCode | null) ?? null;
  const chosenStatus = String(formData.get('status') ?? 'active');
  // "Save as draft" with the status left as it came: buyers must not get it.
  const status =
    formData.get('intent') === 'draft' && chosenStatus === 'active' ? 'draft' : chosenStatus;

  let data: z.infer<typeof createSchema>;
  try {
    data = createSchema.parse({
      title: String(formData.get('title') ?? ''),
      slug: nullableString(formData.get('slug')) ?? undefined,
      status,
      addressFull: String(formData.get('addressFull') ?? ''),
      addressPublicPart: nullableString(formData.get('addressPublicPart')),
      priceCents: priceToCents(formData.get('price') as string | null),
      currency: nullableString(formData.get('currency')) ?? 'USD',
      market: createMarket,
      fees: parseFees(formData, createMarket ?? DEFAULT_MARKET),
      beds: nullableInt(formData.get('beds')),
      baths: halfSteps(formData.get('baths')),
      // H7: convert ft²→m² when the selected market uses imperial units.
      m2: areaInUnitToM2(formData.get('m2'), createMarket),
      m2Covered: areaInUnitToM2(formData.get('m2Covered'), createMarket),
      operationType: nullableString(formData.get('operationType')) as
        | 'sale'
        | 'rent'
        | 'temporary'
        | null,
      propertyType: nullableString(formData.get('propertyType')) as
        | 'apartment'
        | 'house'
        | 'ph'
        | 'land'
        | 'office'
        | 'commercial'
        | 'warehouse'
        | null,
      neighborhood: nullableString(formData.get('neighborhood')),
      parkingSpots: nullableInt(formData.get('parkingSpots')),
      floor: nullableString(formData.get('floor')),
      age: nullableString(formData.get('age')),
      orientation: nullableString(formData.get('orientation')),
      disposition: nullableString(formData.get('disposition')),
      amenities: parseStringArray(formData.get('amenities')),
      descriptionLong: nullableString(formData.get('descriptionLong')),
      notes: nullableString(formData.get('notes')),
      lat: coordOnCreate(formData.get('lat'), -90, 90),
      lng: coordOnCreate(formData.get('lng'), -180, 180),
    });
    nullUnpairedCoords(data);
  } catch (err) {
    return refusedInput(err);
  }

  // B1: active-listing cap. Block a slot-occupying create once the WORKSPACE's
  // genuinely-active inventory count (active/pending/held — terminal
  // sold/rented are excluded so closed deals never block new listings)
  // reaches the plan's listingCap. Drafts are exempt and existing listings are
  // never touched.
  //
  // This is the FRIENDLY gate, not the authoritative one: it reads a count
  // taken before the insert, so concurrent creates at cap-1 all pass it.
  // settleActiveListingSlot below closes that race after the row exists.
  const used = isActiveListingStatus(status)
    ? await countActiveListings(user.id)
    : 0;
  const capDecision = listingCapDecision(used, status);
  if (!capDecision.allowed) {
    return { error: 'listing_limit_exceeded' };
  }

  const submittedPhotoKeys = formData.getAll('photoKeys').map(String);
  const submittedIntentTokens = formData.getAll('photoIntentTokens').map(String);
  const uploadedPhotoRefs = submittedPhotoKeys
    .map((r2Key, index) => ({
      r2Key,
      intentToken: submittedIntentTokens[index] ?? '',
    }))
    .filter(({ r2Key }) => Boolean(r2Key) && isOwnUploadKey(user.id, r2Key));
  if (uploadedPhotoRefs.some(({ intentToken }) => !intentToken)) {
    return { error: 'upload_intent_required' };
  }
  const verifiedUploadedPhotos: Array<{
    r2Key: string;
    intentToken: string;
    observedContentType: string;
    observedBytes: number;
  }> = [];
  for (const photo of uploadedPhotoRefs) {
    const sizeCheck = await checkUploadedObjectSize(photo.r2Key);
    if (!sizeCheck.ok) {
      return { error: sizeCheck.error };
    }
    const metadata = await headObject(photo.r2Key);
    if (!metadata) {
      return { error: 'upload_not_found' };
    }
    verifiedUploadedPhotos.push({
      ...photo,
      observedContentType: metadata.contentType ?? '',
      observedBytes: metadata.sizeBytes,
    });
  }

  const intent = nullableString(formData.get('intent'));

  let row: Awaited<ReturnType<typeof createListingService>>;
  try {
    // "Create and publish" goes live further down, once its photos are attached.
    row = await createListingService(user.id, { ...data, isPublished: false });
  } catch (err) {
    console.error('[createListing] save failed', err);
    return { error: 'create_failed' };
  }

  // Authoritative cap enforcement. Serializes with every other creator in the
  // workspace and demotes this row to draft when the last slot went to someone
  // else between the check above and the insert.
  let capDemoted = false;
  if (isActiveListingStatus(row.status)) {
    try {
      const settlement = await settleActiveListingSlot({
        userId: user.id,
        listingId: row.id,
        fallbackStatus: 'draft',
      });
      capDemoted = settlement.demoted;
    } catch (err) {
      console.error('[createListing] active-slot settlement failed', err);
    }
  }

  const importedPhotos: Array<{ r2Key: string }> = [];
  if (importId) {
    try {
      const fetched = await loadImportForUser(importId, user.id, row.orgId);

      if (!fetched) {
        // Silently skip — don't expose whether the id exists
      } else {
        const payload = fetched.payload as ListingImportPayload | undefined;
        const downloaded = payload?.downloadedPhotos ?? [];
        importedPhotos.push(...downloaded.map((photo) => ({ r2Key: photo.r2Key })));
      }
    } catch (photoErr) {
      console.error('[createListing] failed to attach import photos', photoErr);
    }
  }

  // SECURITY (T3 IDOR): client-supplied photoKeys MUST belong to THIS user's
  // upload namespace. Without this an authenticated agent could attach another
  // tenant's `uploads/<victimId>/<uuid>` object and serve it (isPublic:true) on
  // their public /p, /u, /v pages. Mirrors the sibling REST guard in
  // /api/listings/[id]/photos (the documented H2/H4/H10 boundary). Drop any key
  // that fails the ownership check rather than persisting it.
  if (importedPhotos.length > 0 || verifiedUploadedPhotos.length > 0) {
    try {
      const attached = await attachCreatedListingPhotos({
        userId: user.id,
        listingId: row.id,
        imported: importedPhotos,
        uploaded: verifiedUploadedPhotos,
      });
      if (!attached.ok) {
        console.error('[createListing] durable photo attachment rejected', attached);
      }
    } catch (err) {
      console.error('[createListing] failed to durably attach photos', err);
    }
  }

  // Without a photo it stays unpublished and its page asks for one, exactly as
  // the publish button does.
  let published = false;
  if (intent === 'publish' && row.status === 'active' && !capDemoted) {
    try {
      published = await publishListing(row.id);
    } catch (err) {
      console.error('[createListing] publish failed', err);
    }
  }
  await refreshListingMatches(user.id, row.id, { alert: published });

  revalidatePath(`/${locale}/app/listings`);
  // Create-and-publish puts the listing on the agent's public storefront right
  // away: drop the cached pages the same way publishing from the detail does.
  if (published) {
    try {
      const profile = await getAgentProfileByUserId(user.id);
      for (const loc of locales) {
        if (row.publicSlug) revalidatePath(`/${loc}/p/${row.publicSlug}`);
        if (profile?.slug) {
          revalidatePath(`/${loc}/u/${profile.slug}/listings/${row.slug}`);
          revalidatePath(`/${loc}/u/${profile.slug}`);
        }
      }
    } catch (err) {
      console.error('[createListing] storefront revalidation failed', err);
    }
  }
  redirect(
    capDemoted
      ? `/${locale}/app/listings/${row.id}?error=listing_limit_exceeded`
      : `/${locale}/app/listings/${row.id}`,
  );
}

const updateSchema = createSchema
  .partial()
  .extend({ title: z.string().max(200, 'title_too_long').nullish() });

/** Redirects once saved, like createListingAction. */
export async function updateListingAction(
  locale: string,
  listingId: string,
  formData: FormData,
): Promise<Refusal | void> {
  const user = await ensureUserOrRedirect(locale);
  await guardNotViewerOnListing(locale, listingId);

  const marketForUpdate =
    (nullableString(formData.get('market')) as MarketCode | null) ?? null;

  // Parse defensively: amenities go through parseStringArray (a raw JSON.parse
  // SyntaxError on a crafted/buggy request would otherwise be an unhandled
  // 500), and a Zod validation failure is returned to the form.
  let data: z.infer<typeof updateSchema>;
  try {
    data = updateSchema.parse({
      // A caller that sends no title field leaves the saved one alone.
      title: formData.has('title') ? nullableString(formData.get('title')) : undefined,
      status: formData.get('status') ?? undefined,
      addressFull: nullableString(formData.get('addressFull')) ?? undefined,
      addressPublicPart: nullableString(formData.get('addressPublicPart')),
      priceCents: priceToCents(formData.get('price') as string | null),
      currency: nullableString(formData.get('currency')) ?? 'USD',
      market: marketForUpdate,
      fees: parseFees(formData, marketForUpdate ?? DEFAULT_MARKET),
      beds: nullableInt(formData.get('beds')),
      baths: halfSteps(formData.get('baths')),
      // H7: convert ft²→m² when the selected market uses imperial units.
      m2: areaInUnitToM2(formData.get('m2'), marketForUpdate),
      m2Covered: areaInUnitToM2(formData.get('m2Covered'), marketForUpdate),
      operationType: nullableString(formData.get('operationType')) as
        | 'sale'
        | 'rent'
        | 'temporary'
        | null,
      propertyType: nullableString(formData.get('propertyType')) as
        | 'apartment'
        | 'house'
        | 'ph'
        | 'land'
        | 'office'
        | 'commercial'
        | 'warehouse'
        | null,
      neighborhood: nullableString(formData.get('neighborhood')),
      parkingSpots: nullableInt(formData.get('parkingSpots')),
      floor: nullableString(formData.get('floor')),
      age: nullableString(formData.get('age')),
      orientation: nullableString(formData.get('orientation')),
      disposition: nullableString(formData.get('disposition')),
      amenities: parseStringArray(formData.get('amenities')),
      descriptionLong: nullableString(formData.get('descriptionLong')),
      notes: nullableString(formData.get('notes')),
      lat: coordOnUpdate(formData.get('lat'), -90, 90),
      lng: coordOnUpdate(formData.get('lng'), -180, 180),
    });
    nullUnpairedCoords(data);
  } catch (err) {
    return refusedInput(err);
  }

  const existingListing = await getListingPrivate(user.id, listingId);
  if (!existingListing) {
    redirect(`/${locale}/app/listings`);
    return;
  }
  if (existingListing.isSample) {
    redirect(`/${locale}/app/listings/${listingId}?error=sample_read_only`);
    return;
  }

  // Run the service outside the redirect so a service failure routes back to
  // the listing page instead of surfacing as a 500 (and without swallowing
  // Next's redirect-control throw, which is raised below on success).
  let capDemoted = false;
  try {
    const leavingBookable =
      existingListing.status !== data.status &&
      (data.status === 'sold' ||
        data.status === 'rented' ||
        data.status === 'held' ||
        data.status === 'draft');
    await updateListingService(user.id, listingId, {
      addressFull: data.addressFull ?? '',
      ...data,
      ...(data.status === 'sold' || data.status === 'rented'
        ? { acceptsViewings: false }
        : {}),
    });
    if (leavingBookable) {
      await cancelListingViewingsAndNotify({
        userId: user.id,
        listingId,
      });
    }
    // B1: flipping a draft (or a closed sold/rented) into active/pending/held
    // consumes a plan slot exactly like a create does, so it has to clear the
    // same cap. Settling AFTER the write keeps the agent's other field edits —
    // only the status is rolled back to what it was, and only when the
    // workspace is genuinely out of slots. A listing that was ALREADY active
    // is skipped, so an over-cap workspace can still edit its inventory.
    if (
      !isActiveListingStatus(existingListing.status) &&
      data.status !== undefined &&
      isActiveListingStatus(data.status)
    ) {
      const settlement = await settleActiveListingSlot({
        userId: user.id,
        listingId,
        fallbackStatus: existingListing.status,
      });
      capDemoted = settlement.demoted;
    }
    if (
      existingListing?.priceCents != null &&
      data.priceCents != null &&
      existingListing.priceCents !== data.priceCents &&
      // Two amounts in different currencies are not a price drop.
      (data.currency ?? existingListing.currency) === existingListing.currency
    ) {
      try {
        await recordMarketingEvent({
          userId: user.id,
          listingId,
          event: 'listing_price_changed',
          opportunityType:
            data.priceCents < existingListing.priceCents
              ? 'price_improvement'
              : null,
          metadata: {
            previousPriceCents: existingListing.priceCents,
            priceCents: data.priceCents,
            currency: data.currency ?? existingListing.currency,
          },
        });
      } catch {
        // Marketing memory should never block an agent from saving a listing.
      }
    }
  } catch (err) {
    console.error('[updateListing] save failed', err);
    return { error: 'generic' };
  }

  if (matchFieldsChanged(existingListing, data)) {
    await refreshListingMatches(user.id, listingId);
  }

  revalidatePath(`/${locale}/app/listings`);
  revalidatePath(`/${locale}/app/listings/${listingId}`);
  const [profile, videoSlugs] = await Promise.all([
    getAgentProfileByUserId(user.id),
    publicSlugsForListing(listingId),
  ]);
  for (const loc of locales) {
    if (existingListing.publicSlug) {
      revalidatePath(`/${loc}/p/${existingListing.publicSlug}`);
    }
    if (profile?.slug && existingListing.slug) {
      revalidatePath(`/${loc}/u/${profile.slug}/listings/${existingListing.slug}`);
      revalidatePath(`/${loc}/u/${profile.slug}`);
    }
    for (const vSlug of videoSlugs) {
      revalidatePath(`/${loc}/v/${vSlug}`);
    }
  }
  redirect(
    capDemoted
      ? `/${locale}/app/listings/${listingId}?tab=details&error=listing_limit_exceeded`
      : `/${locale}/app/listings/${listingId}?tab=details&saved=1`,
  );
}

export async function setFieldVisibilityAction(
  locale: string,
  listingId: string,
  field: PublicFieldName,
  visibility: 'public' | 'private',
): Promise<void> {
  const user = await ensureUserOrRedirect(locale);
  await guardNotViewerOnListing(locale, listingId);

  const listing = await getListingPrivate(user.id, listingId);
  if (!listing) return;
  if (listing.isSample) {
    redirect(`/${locale}/app/listings/${listingId}?error=sample_read_only`);
  }
  await setFieldVisibilityService(user.id, listingId, field, visibility);
  revalidatePath(`/${locale}/app/listings/${listingId}`);
}

export async function refreshMatchScoresAction(
  locale: string,
  listingId: string,
): Promise<void> {
  const user = await ensureUserOrRedirect(locale);
  await guardNotViewerOnListing(locale, listingId);

  const listing = await getListingPrivate(user.id, listingId);
  if (!listing) return;
  if (listing.isSample) {
    redirect(`/${locale}/app/listings/${listingId}?error=sample_read_only`);
  }
  await rankLeadsForListing(user.id, listing, { limit: 5, persist: true });
  revalidatePath(`/${locale}/app/listings/${listingId}`);
}
