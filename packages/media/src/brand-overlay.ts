import satori from 'satori';
import sharp from 'sharp';
import { loadOverlayFonts } from './fonts';
import { clipBrandNameForRender } from './brand-name';
import { OVERLAY_SAFE_ZONES } from './overlay-safe-zones';
import type { ClosingAspect } from './closing-templates';
import { fitLogo, renderableText } from './render-text';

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
  const brandName = clipBrandNameForRender(
    input.brandName && renderableText(input.brandName),
  );
  if (!brandName && !input.brandLogoPng) return null;

  const zone = OVERLAY_SAFE_ZONES[input.aspect];
  const scale = input.aspect === '16:9' ? 1 : 0.78;
  const px = (n: number) => Math.round(n * scale);
  const fonts = await loadOverlayFonts();
  // A corrupt uploaded logo must never fail a paid render: null = wordmark only.
  const logo = await fitLogo(input.brandLogoPng, {
    width: Math.round((zone.width - 2 * zone.paddingX) * 0.4),
    height: px(96),
  });
  // On portrait and square the listing card spans the full width of the lower
  // third, so a bottom-right logo would sit on top of the price. Stack it under
  // the wordmark instead.
  const stacked = input.aspect !== '16:9';

  const node: any = {
    type: 'div',
    props: {
      style: {
        width: zone.width,
        height: zone.height,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'flex-end',
        justifyContent: 'flex-start',
        gap: px(20),
        paddingTop: zone.paddingTop,
        paddingRight: zone.paddingX,
        fontFamily: 'Inter',
      },
      children: [
        brandName
          ? {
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
            }
          : null,
        stacked && logo
          ? {
              type: 'img',
              props: {
                src: `data:image/png;base64,${logo.png.toString('base64')}`,
                width: logo.width,
                height: logo.height,
              },
            }
          : null,
      ].filter(Boolean),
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

  if (logo && !stacked) {
    png = png.composite([
      {
        input: logo.png,
        top: Math.max(zone.height - zone.paddingBottom - logo.height, 0),
        left: Math.max(zone.width - zone.paddingX - logo.width, 0),
      },
    ]);
  }
  return png.toBuffer();
}
