import satori from 'satori';
import sharp from 'sharp';
import { loadOverlayFonts } from './fonts';
import { clipBrandNameForRender } from './brand-name';
import { OVERLAY_SAFE_ZONES } from './overlay-safe-zones';
import type { ClosingAspect } from './closing-templates';

/**
 * The brand mark as its OWN transparent layer.
 *
 * It is separate from the listing overlay for two product reasons:
 *   1. Portal listing media (Zillow among others) does not accept persistently
 *      branded video, so the portal export needs the identical render with this
 *      layer omitted. Same Veo spend, two files.
 *   2. Even on the branded social cut, agents prefer the mark to introduce the
 *      video and then get out of the way. PORTAL_BRANDING_SECONDS is the cap the
 *      assemble filter applies via `enable='lte(t,N)'`.
 */
export const PORTAL_BRANDING_SECONDS = 15;

export interface BrandOverlayInput {
  aspect: ClosingAspect;
  brandName?: string;
  brandLogoPng?: Buffer;
}

/** Returns null when there is no brand to draw (solo agent with no branding). */
export async function renderBrandOverlayPng(
  input: BrandOverlayInput,
): Promise<Buffer | null> {
  const brandName = clipBrandNameForRender(input.brandName);
  if (!brandName && !input.brandLogoPng) return null;

  const zone = OVERLAY_SAFE_ZONES[input.aspect];
  const scale = input.aspect === '16:9' ? 1 : 0.78;
  const px = (n: number) => Math.round(n * scale);
  const fonts = await loadOverlayFonts();

  const node: any = {
    type: 'div',
    props: {
      style: {
        width: zone.width,
        height: zone.height,
        display: 'flex',
        alignItems: 'flex-start',
        justifyContent: 'flex-end',
        paddingTop: zone.paddingTop,
        paddingRight: zone.paddingX,
        fontFamily: 'Inter',
      },
      children: brandName
        ? [
            {
              type: 'div',
              props: {
                style: {
                  fontSize: px(24),
                  fontWeight: 700,
                  color: 'rgba(255,255,255,0.92)',
                  textTransform: 'uppercase',
                  letterSpacing: '0.18em',
                  background: 'rgba(20,20,30,0.45)',
                  borderRadius: 999,
                  padding: `${px(10)}px ${px(22)}px`,
                },
                children: brandName,
              },
            },
          ]
        : [],
    },
  };

  const svg = await satori(node, {
    width: zone.width,
    height: zone.height,
    fonts: [
      { name: 'Inter', data: fonts.regular, weight: 400, style: 'normal' },
      { name: 'Inter', data: fonts.bold, weight: 700, style: 'normal' },
    ],
  });

  let png = sharp(Buffer.from(svg)).ensureAlpha().png();

  if (input.brandLogoPng) {
    // A corrupt uploaded logo must never fail a paid render.
    try {
      const logoHeight = px(96);
      const logo = await sharp(input.brandLogoPng)
        .resize({ height: logoHeight, withoutEnlargement: true, fit: 'inside' })
        .png()
        .toBuffer();
      const m = await sharp(logo).metadata();
      png = png.composite([
        {
          input: logo,
          top: Math.max(
            zone.height - zone.paddingBottom - (m.height ?? logoHeight),
            0,
          ),
          left: Math.max(zone.width - zone.paddingX - (m.width ?? 200), 0),
        },
      ]);
    } catch {
      // wordmark only
    }
  }
  return png.toBuffer();
}
