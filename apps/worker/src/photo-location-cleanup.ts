import { eq, isNotNull } from 'drizzle-orm';
import { agentProfile, db, instanceSettings, listingPhotos } from '@reeltor/db';
import { removeStoredPhotoLocation } from '@reeltor/media/photo-location';

const MARKER = 'system.photo_location_cleanup';
const DONE = 'done';
/** Files that are gone fail on every start; do not read all photos forever. */
const MAX_PASSES = 3;

/**
 * Photos and avatars uploaded before v1.5 may still hold the GPS position they
 * were taken at. Cleans them once, one at a time, after an upgrade.
 */
export async function cleanOldPhotoLocations(
  clean: (key: string) => Promise<boolean> = removeStoredPhotoLocation,
): Promise<void> {
  const [marker] = await db
    .select({ value: instanceSettings.valueEncrypted })
    .from(instanceSettings)
    .where(eq(instanceSettings.key, MARKER))
    .limit(1);
  if (marker?.value === DONE) return;

  const photos = await db.select({ key: listingPhotos.r2Key }).from(listingPhotos);
  const avatars = await db
    .select({ key: agentProfile.avatarR2Key })
    .from(agentProfile)
    .where(isNotNull(agentProfile.avatarR2Key));
  let failed = 0;
  for (const key of new Set([...photos, ...avatars].map((row) => row.key!))) {
    if (!(await clean(key))) failed++;
  }

  const pass = Number(marker?.value ?? 0) + 1;
  const value = failed === 0 || pass >= MAX_PASSES ? DONE : String(pass);
  await db
    .insert(instanceSettings)
    .values({ key: MARKER, valueEncrypted: value, isSecret: false })
    .onConflictDoUpdate({
      target: instanceSettings.key,
      set: { valueEncrypted: value, updatedAt: new Date() },
    });
  if (failed > 0) console.warn(`[worker] ${failed} photo(s) could not be checked for a location`);
}
