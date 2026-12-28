import { uprightPhoto } from '@reeltor/media/photo-location';
import {
  getObjectBuffer,
  guessContentTypeFromKey,
} from '@reeltor/storage-notify/storage';

const MAX_OG_IMAGE_BYTES = 8 * 1024 * 1024;

function detectImageMime(buf: Buffer, key: string): string | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (
    buf.length >= 6 &&
    (buf.toString('ascii', 0, 6) === 'GIF87a' ||
      buf.toString('ascii', 0, 6) === 'GIF89a')
  ) {
    return 'image/gif';
  }
  const guessed = guessContentTypeFromKey(key);
  if (guessed && guessed.startsWith('image/')) {
    return guessed;
  }
  return null;
}

/**
 * Load an image directly from unified storage (`local` or `s3`) as a base64
 * `data:` URI for Satori `ImageResponse`. Avoids self-HTTP loopback fetches
 * against `localhost:3000` and works with zero public CDN or external URLs.
 */
export async function loadStorageImageDataUri(
  key: string | null | undefined,
): Promise<string | null> {
  if (!key) return null;
  try {
    const buf = await getObjectBuffer(key);
    if (buf.length === 0 || buf.length > MAX_OG_IMAGE_BYTES) return null;
    const mime = detectImageMime(buf, key);
    if (!mime) return null;
    const upright = await uprightPhoto(buf);
    return `data:${mime};base64,${upright.toString('base64')}`;
  } catch {
    return null;
  }
}
