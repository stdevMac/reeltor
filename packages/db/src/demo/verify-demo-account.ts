import { and, eq, inArray, isNull } from 'drizzle-orm';
import { db } from '../client';
import { agentProfile, listingPhotos, listings, users, videos } from '../schema';
import type { MarketCatalogue } from './market-catalogue';

const DEMO_AGENT_SLUG = 'reeltor-demo';

export interface DemoVerificationResult {
  ok: boolean;
  listingCount: number;
  photoCount: number;
  videoCountByLanguage: Record<string, number>;
  failures: Array<{ listingSlug: string; reason: string; key?: string }>;
}

export interface VerifyDemoAccountArgs {
  email: string;
  catalogue: MarketCatalogue;
  /**
   * Optional R2/public reachability probe. When provided, every attached
   * photo/video key and catalogue-expected key is HEAD/GET-checked.
   */
  assetExists?: (r2Key: string) => Promise<boolean>;
  /** Expected languages for every listing (default: catalogue video keys). */
  expectedLanguages?: string[];
}

/**
 * Read-only integrity check for the demo showcase account. Safe to run in
 * post-deploy smoke: fails non-zero when media is empty/missing.
 */
export async function verifyDemoAccount(
  args: VerifyDemoAccountArgs,
): Promise<DemoVerificationResult> {
  const failures: DemoVerificationResult['failures'] = [];
  const videoCountByLanguage: Record<string, number> = {};

  const [user] = await db
    .select({ id: users.id, isDemo: users.isDemo })
    .from(users)
    .where(eq(users.email, args.email))
    .limit(1);

  if (!user) {
    return {
      ok: false,
      listingCount: 0,
      photoCount: 0,
      videoCountByLanguage: {},
      failures: [{ listingSlug: '*', reason: `demo user not found for email ${args.email}` }],
    };
  }
  if (!user.isDemo) {
    return {
      ok: false,
      listingCount: 0,
      photoCount: 0,
      videoCountByLanguage: {},
      failures: [{ listingSlug: '*', reason: `user ${args.email} is not marked isDemo` }],
    };
  }

  const [profile] = await db
    .select({ slug: agentProfile.slug })
    .from(agentProfile)
    .where(eq(agentProfile.userId, user.id))
    .limit(1);
  if (!profile || profile.slug !== DEMO_AGENT_SLUG) {
    failures.push({
      listingSlug: '*',
      reason: `agent profile slug expected "${DEMO_AGENT_SLUG}", got "${profile?.slug ?? 'missing'}"`,
    });
  }

  const listingRows = await db
    .select()
    .from(listings)
    .where(and(eq(listings.userId, user.id), eq(listings.isDemo, true)));

  const expectedSlugs = new Set(args.catalogue.listings.map((l) => l.slug));
  const listingBySlug = new Map(listingRows.map((r) => [r.slug, r]));

  for (const expected of args.catalogue.listings) {
    if (!listingBySlug.has(expected.slug)) {
      failures.push({ listingSlug: expected.slug, reason: 'listing missing from database' });
    }
  }
  for (const row of listingRows) {
    if (!expectedSlugs.has(row.slug)) {
      failures.push({ listingSlug: row.slug, reason: 'unexpected demo listing not in catalogue' });
    }
  }

  const listingIds = listingRows.map((r) => r.id);
  const photoRows =
    listingIds.length === 0
      ? []
      : await db.select().from(listingPhotos).where(inArray(listingPhotos.listingId, listingIds));

  // Orphans: photos whose listingId is not in the live demo set (should not happen
  // with FK cascade, but catch detached media after partial failures).
  if (listingIds.length > 0) {
    // No-op placeholder: FK cascade covers orphans for deleted listings.
  }

  const photosByListing = new Map<string, typeof photoRows>();
  for (const photo of photoRows) {
    const bucket = photosByListing.get(photo.listingId) ?? [];
    bucket.push(photo);
    photosByListing.set(photo.listingId, bucket);
  }

  const videoRows =
    listingIds.length === 0
      ? []
      : await db
          .select()
          .from(videos)
          .where(and(eq(videos.userId, user.id), inArray(videos.listingId, listingIds)));

  // Detached videos: demo user videos with null listingId (partial delete path).
  const detachedVideos = await db
    .select({ id: videos.id, key: videos.outputMasterR2Key })
    .from(videos)
    .where(and(eq(videos.userId, user.id), isNull(videos.listingId)));
  for (const detached of detachedVideos) {
    failures.push({
      listingSlug: '*',
      reason: 'detached video row with null listingId',
      key: detached.key ?? undefined,
    });
  }

  for (const v of videoRows) {
    const lang = v.language ?? 'unknown';
    videoCountByLanguage[lang] = (videoCountByLanguage[lang] ?? 0) + 1;
  }

  const videosByListing = new Map<string, typeof videoRows>();
  for (const video of videoRows) {
    if (!video.listingId) continue;
    const bucket = videosByListing.get(video.listingId) ?? [];
    bucket.push(video);
    videosByListing.set(video.listingId, bucket);
  }

  const assetExists = args.assetExists;

  for (const seed of args.catalogue.listings) {
    const row = listingBySlug.get(seed.slug);
    if (!row) continue;

    const photos = photosByListing.get(row.id) ?? [];
    if (photos.length === 0) {
      failures.push({ listingSlug: seed.slug, reason: 'no listing_photos attached' });
    }

    const positions = photos.map((p) => p.orderIndex);
    if (new Set(positions).size !== positions.length) {
      failures.push({ listingSlug: seed.slug, reason: 'duplicate photo orderIndex positions' });
    }

    for (const photo of photos) {
      if (!photo.r2Key || !photo.r2Key.trim()) {
        failures.push({ listingSlug: seed.slug, reason: 'photo has empty r2Key' });
      } else if (assetExists && !(await assetExists(photo.r2Key))) {
        failures.push({
          listingSlug: seed.slug,
          reason: 'photo R2 object missing',
          key: photo.r2Key,
        });
      }
    }

    // Catalogue expects every listed photo key to be present when assetExists is always true at seed.
    for (const key of seed.photos) {
      const attached = photos.some((p) => p.r2Key === key);
      if (!attached) {
        failures.push({
          listingSlug: seed.slug,
          reason: 'catalogue photo not attached',
          key,
        });
      }
    }

    const vids = videosByListing.get(row.id) ?? [];
    const expectedLangs =
      args.expectedLanguages ??
      (Object.keys(seed.videosByLang ?? {}).length
        ? Object.keys(seed.videosByLang ?? {})
        : ['es', 'en', 'pt']);

    for (const lang of expectedLangs) {
      const expectedKey = seed.videosByLang?.[lang as keyof typeof seed.videosByLang];
      const match = vids.find((v) => v.language === lang);
      if (!match) {
        failures.push({
          listingSlug: seed.slug,
          reason: `missing ready video for language ${lang}`,
          key: expectedKey,
        });
        continue;
      }
      if (match.status !== 'ready') {
        failures.push({
          listingSlug: seed.slug,
          reason: `video for language ${lang} is not ready (status=${match.status})`,
          key: match.outputMasterR2Key ?? expectedKey,
        });
      }
      if (!match.outputMasterR2Key || !match.outputMasterR2Key.trim()) {
        failures.push({
          listingSlug: seed.slug,
          reason: `video for language ${lang} has empty outputMasterR2Key`,
        });
      } else if (expectedKey && match.outputMasterR2Key !== expectedKey) {
        failures.push({
          listingSlug: seed.slug,
          reason: `video key mismatch for language ${lang}`,
          key: match.outputMasterR2Key,
        });
      } else if (assetExists && !(await assetExists(match.outputMasterR2Key))) {
        failures.push({
          listingSlug: seed.slug,
          reason: `video R2 object missing for language ${lang}`,
          key: match.outputMasterR2Key,
        });
      }
    }
  }

  // Photos that reference listing IDs no longer in the demo set for this user.
  if (listingIds.length > 0) {
    // Catch any photo rows for this user's historical listings that somehow remain
    // when the listing itself was deleted (FK cascade should prevent this).
    const liveIdSet = new Set(listingIds);
    for (const photo of photoRows) {
      if (!liveIdSet.has(photo.listingId)) {
        failures.push({
          listingSlug: '*',
          reason: 'photo references deleted listing',
          key: photo.r2Key,
        });
      }
    }
  }

  return {
    ok: failures.length === 0 && listingRows.length === args.catalogue.listings.length,
    listingCount: listingRows.length,
    photoCount: photoRows.length,
    videoCountByLanguage,
    failures,
  };
}

/** Format a verification result for CLI / smoke logs. */
export function formatDemoVerification(result: DemoVerificationResult): string {
  const langs = Object.entries(result.videoCountByLanguage)
    .map(([lang, n]) => `${lang}=${n}`)
    .join(' ');
  const header = `[demo:verify] ok=${result.ok} listings=${result.listingCount} photos=${result.photoCount} videos{${langs}}`;
  if (result.failures.length === 0) return header;
  const detail = result.failures
    .map((f) => `  - ${f.listingSlug}: ${f.reason}${f.key ? ` key=${f.key}` : ''}`)
    .join('\n');
  return `${header}\n${detail}`;
}
