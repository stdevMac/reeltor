// Twitter card image for /u/<slug>/listings/<listingSlug> — re-exports
// the OG card composition so iMessage / WhatsApp / Twitter never drift
// from a single source of truth.

// `runtime` is declared directly (not re-exported): Next's route-config
// analyzer can't follow a re-exported `runtime` and warns + falls back to the
// default. Keep it in sync with opengraph-image.
export {
  default,
  alt,
  size,
  contentType,
} from './opengraph-image';
// `runtime`/`revalidate` are declared directly (not re-exported): Next's
// analyzer can't follow re-exported config. Keep in sync with opengraph-image.
export const runtime = 'nodejs';
export const revalidate = 3600;
