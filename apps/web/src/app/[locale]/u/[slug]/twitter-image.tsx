// Twitter card image for /u/<slug> — visually identical to the OG card
// so the WA / Twitter / iMessage preview is a single source of truth. We
// re-export the default + Next file-convention exports from the sibling
// opengraph-image so we don't drift a pixel.
//
// (Next's file convention reads `default`, `alt`, `size`, and `contentType`
// as ESM exports — re-exporting them keeps both surfaces in sync. `runtime`
// is the exception: the route-config analyzer can't follow a re-exported
// `runtime` and warns + falls back to the default, so it's declared directly
// below, kept in sync with opengraph-image.)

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
