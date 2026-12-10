// Re-export the OG image as the Twitter card image.
export { default } from './opengraph-image';
export { alt, size, contentType } from './opengraph-image';
// `runtime` and `revalidate` must be direct `export const`s — Next's
// route-config analyzer can't follow a re-exported value and falls back to the
// default with a build warning. Keep these in sync with opengraph-image.
export const runtime = 'nodejs';
export const revalidate = 3600;
