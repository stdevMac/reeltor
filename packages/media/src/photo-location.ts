import sharp from 'sharp';
import { getObjectBuffer, putObject } from '@reeltor/storage-notify/r2';

const GPS_IFD_TAG = 0x8825;
const MIME = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' } as const;

/** True when the EXIF block points to GPS data. */
function exifHasGps(exif: Buffer): boolean {
  const start = exif.subarray(0, 4).toString('latin1') === 'Exif' ? 6 : 0;
  const tiff = exif.subarray(start);
  const little = tiff.subarray(0, 2).toString('latin1') === 'II';
  const u16 = (at: number) => (little ? tiff.readUInt16LE(at) : tiff.readUInt16BE(at));
  const u32 = (at: number) => (little ? tiff.readUInt32LE(at) : tiff.readUInt32BE(at));
  try {
    const ifd = u32(4);
    for (let i = 0; i < u16(ifd); i++) {
      if (u16(ifd + 2 + i * 12) === GPS_IFD_TAG) return true;
    }
    return false;
  } catch {
    // Damaged block: re-encoding drops it, which is the safe side.
    return true;
  }
}

/**
 * The photo without the place it was taken, or null when it carries none.
 * Phones write GPS coordinates into photos, which would give away an address the
 * agent chose to hide.
 */
export async function withoutLocation(
  photo: Buffer,
): Promise<{ bytes: Buffer; contentType: string } | null> {
  const meta = await sharp(photo).metadata();
  const located =
    (meta.exif && exifHasGps(meta.exif)) || meta.xmp?.includes('GPSL') || false;
  if (!located || !(meta.format in MIME)) return null;
  const format = meta.format as keyof typeof MIME;
  const animated = (meta.pages ?? 1) > 1;
  // Phones and browsers still show a photo whose last bytes are missing.
  const image = sharp(photo, { animated, failOn: 'none' });
  const bytes = await (animated ? image : image.rotate())
    .keepIccProfile()
    .toFormat(format, format === 'png' ? {} : { quality: 92 })
    .toBuffer();
  return { bytes, contentType: MIME[format] };
}

/**
 * The photo with its pixels the right way up. Phones store portrait photos
 * sideways plus a note to turn them, which image renderers do not read.
 */
export async function uprightPhoto(photo: Buffer): Promise<Buffer> {
  const { orientation = 1 } = await sharp(photo).metadata();
  if (orientation === 1) return photo;
  return sharp(photo, { failOn: 'none' }).rotate().toBuffer();
}

/**
 * Removes the location from a stored photo. False means the photo could not be
 * checked and is still as it was.
 */
export async function removeStoredPhotoLocation(key: string): Promise<boolean> {
  try {
    const photo = await getObjectBuffer(key);
    const clean = await withoutLocation(photo);
    if (clean) await putObject(key, clean.bytes, clean.contentType);
    return true;
  } catch (err) {
    console.warn(`[photo-location] could not check ${key}:`, (err as Error).message);
    return false;
  }
}
