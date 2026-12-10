import sharp from 'sharp';

/**
 * Widths the public image endpoints will render: 160 for gallery strips and
 * avatars, 480/960 for cards, 1600 for the detail hero. Kept to a short
 * allowlist so a caller cannot make the server rasterise arbitrary sizes and
 * so the edge cache converges on a handful of variants per photo.
 */
export const THUMBNAIL_WIDTHS = [160, 480, 960, 1600] as const;
export type ThumbnailWidth = (typeof THUMBNAIL_WIDTHS)[number];

export function isThumbnailWidth(value: unknown): value is ThumbnailWidth {
  return (
    typeof value === 'number' &&
    (THUMBNAIL_WIDTHS as readonly number[]).includes(value)
  );
}

/**
 * Downscale a listing photo to a card thumbnail. Source photos are typically
 * 2–4 MP JPEGs straight off a phone or a portal scrape (300–800 KB each), far
 * too heavy for a 200 px card on mobile data. Rotation honours EXIF so a
 * portrait shot does not come back sideways; `withoutEnlargement` keeps a
 * small source from being blurred up.
 */
export async function renderThumbnail(
  source: Buffer,
  width: ThumbnailWidth,
): Promise<Buffer> {
  return sharp(source)
    .rotate()
    .resize({ width, withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();
}
