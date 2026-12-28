import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { db, listingPhotos, listings } from '@reeltor/db';
import { PUBLISHABLE_STATUSES } from '@reeltor/listings';
import { THUMBNAIL_WIDTHS, type ThumbnailWidth } from '@reeltor/media/thumbnail';
import { env } from '@/env';
import { demoCataloguePhotos } from '@/lib/demo-catalogue-media';

/** Card thumbnails: the two sizes a listing-card `srcset` needs. */
const COVER_WIDTHS: readonly ThumbnailWidth[] = [480, 960];
/** Detail hero: phone, tablet and desktop-retina rungs. */
const HERO_WIDTHS: readonly ThumbnailWidth[] = [480, 960, 1600];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEMO_CATALOGUE_PHOTO_ID_RE = /^demo-catalogue-(.+)-photo-(\d+)$/;

export function isPublicMediaId(value: string): boolean {
  return UUID_RE.test(value) || DEMO_CATALOGUE_PHOTO_ID_RE.test(value);
}

/**
 * Listings that public image endpoints may serve. Mirrors
 * `listPublicListingPhotosById` (published, publishable status, not a sample)
 * except that demo listings are allowed — the demo hub and demo detail pages
 * are the one public surface built from them.
 */
function publicListingWhere(listingId: string) {
  return and(
    eq(listings.id, listingId),
    inArray(listings.status, [...PUBLISHABLE_STATUSES]),
    eq(listings.isPublished, true),
    eq(listings.isSample, false),
  );
}

/**
 * Resolve the R2 key of the cover photo a public card may show for a listing.
 * A demo listing whose DB photo rows were pruned falls back to the immutable
 * catalogue key, the same way the hub loader does for its cards.
 *
 * Returns null for anything that is not publicly visible so the route 404s
 * instead of leaking a private photo through the resizer.
 */
export async function resolvePublicCoverKey(
  listingId: string,
): Promise<string | null> {
  const [row] = await db
    .select({
      slug: listings.slug,
      isDemo: listings.isDemo,
      // Drizzle emits unqualified column names in a join-free select, which
      // would make `"id"` inside the subquery resolve to listing_photos.id.
      // Spell the correlated reference out with explicit table names.
      r2Key: sql<string | null>`(
        select coalesce(lp.touched_up_r2_key, lp.r2_key)
        from ${listingPhotos} as lp
        where lp.listing_id = ${sql.raw('"listings"."id"')}
          and lp.is_public = true
        order by lp.order_index asc
        limit 1
      )`,
    })
    .from(listings)
    .where(publicListingWhere(listingId))
    .orderBy(asc(listings.id))
    .limit(1);
  if (!row) return null;
  if (row.r2Key) return row.r2Key;
  if (row.isDemo) return demoCataloguePhotos(row.slug)[0]?.r2Key ?? null;
  return null;
}

/**
 * Resolve one gallery photo of a publicly visible listing. `photoId` is the
 * listing_photos row id, or the synthetic `demo-catalogue-<slug>-photo-<n>`
 * id the demo fallback gallery uses when DB rows are missing.
 */
export async function resolvePublicPhotoKey(
  listingId: string,
  photoId: string,
): Promise<string | null> {
  const catalogue = DEMO_CATALOGUE_PHOTO_ID_RE.exec(photoId);
  if (catalogue) {
    const [row] = await db
      .select({ slug: listings.slug, isDemo: listings.isDemo })
      .from(listings)
      .where(publicListingWhere(listingId))
      .limit(1);
    if (!row?.isDemo || row.slug !== catalogue[1]) return null;
    const index = Number(catalogue[2]) - 1;
    return demoCataloguePhotos(row.slug)[index]?.r2Key ?? null;
  }
  if (!UUID_RE.test(photoId)) return null;
  const [row] = await db
    .select({
      r2Key: sql<string>`coalesce(${listingPhotos.touchedUpR2Key}, ${listingPhotos.r2Key})`,
    })
    .from(listingPhotos)
    .innerJoin(listings, eq(listings.id, listingPhotos.listingId))
    .where(
      and(
        publicListingWhere(listingId),
        eq(listingPhotos.id, photoId),
        eq(listingPhotos.isPublic, true),
      ),
    )
    .limit(1);
  return row?.r2Key ?? null;
}

/** Short content-derived version tag so a replaced or touched-up photo busts the edge cache. */
export function coverVersion(r2Key: string): string {
  return createHash('sha1').update(r2Key).digest('hex').slice(0, 10);
}

export function publicCoverUrl(
  listingId: string,
  r2Key: string,
  width: ThumbnailWidth,
): string {
  return `/api/public/listings/${encodeURIComponent(listingId)}/cover?w=${width}&v=${coverVersion(r2Key)}`;
}

/** `srcset` covering the card widths, for `<img>` cards. */
export function publicCoverSrcSet(listingId: string, r2Key: string): string {
  return COVER_WIDTHS.map(
    (w) => `${publicCoverUrl(listingId, r2Key, w)} ${w}w`,
  ).join(', ');
}

export function publicPhotoUrl(
  listingId: string,
  photoId: string,
  r2Key: string,
  width: ThumbnailWidth,
): string {
  return `/api/public/listings/${encodeURIComponent(listingId)}/photos/${encodeURIComponent(photoId)}?w=${width}&v=${coverVersion(r2Key)}`;
}

function feedPhotoSignature(photoId: string): string {
  return createHmac('sha256', env.AUTH_SECRET)
    .update(`feed-photo.${photoId}`)
    .digest('hex')
    .slice(0, 32);
}

/**
 * Photo address for portal feeds. A portal fetches a whole inventory from one
 * address at once, so these carry a signature that earns a higher rate limit
 * nobody can claim for other photo URLs.
 */
export function feedPhotoUrl(
  listingId: string,
  photoId: string,
  r2Key: string,
): string {
  return `${publicPhotoUrl(listingId, photoId, r2Key, 1600)}&feed=${feedPhotoSignature(photoId)}`;
}

export function isFeedPhotoRequest(req: Request, photoId: string): boolean {
  const given = Buffer.from(new URL(req.url).searchParams.get('feed') ?? '');
  const expected = Buffer.from(feedPhotoSignature(photoId));
  return given.length === expected.length && timingSafeEqual(given, expected);
}

/** Hero `srcset` for the listing detail gallery. */
export function publicPhotoSrcSet(
  listingId: string,
  photoId: string,
  r2Key: string,
): string {
  return HERO_WIDTHS.map(
    (w) => `${publicPhotoUrl(listingId, photoId, r2Key, w)} ${w}w`,
  ).join(', ');
}

export { THUMBNAIL_WIDTHS };
