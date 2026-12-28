import satori from 'satori';
import sharp from 'sharp';
import { rentSuffix } from '@reeltor/listings/money';
import type { ListingMeta } from './types';
import { loadOverlayFonts } from './fonts';
import { clipBrandNameForRender } from './brand-name';
import { statsLine, type AreaUnit } from './overlay-stats';
import type { Lang } from './voiceover-i18n';
import { OVERLAY_SAFE_ZONES } from './overlay-safe-zones';
import type { ClosingAspect } from './closing-templates';
import { fitLogo, renderableText } from './render-text';

export interface OverlayOptions {
  brandName?: string;
  brandLogoPng?: Buffer;
  /** Voiceover language: picks stat words and digit grouping. Defaults 'en'. */
  lang?: Lang;
  /** Market area unit from MARKET_PROFILES. Defaults from the meta shape. */
  areaUnit?: AreaUnit;
  /** Target aspect canvas. Defaults '16:9'. */
  aspect?: ClosingAspect;
}

export async function renderOverlayPng(
  meta: ListingMeta,
  options: OverlayOptions = {},
): Promise<Buffer> {
  const aspect: ClosingAspect = options.aspect ?? '16:9';
  const zone = OVERLAY_SAFE_ZONES[aspect];
  const fonts = await loadOverlayFonts();
  const stats = statsLine(meta, {
    lang: options.lang ?? 'en',
    areaUnit: options.areaUnit,
  });
  const brandName = clipBrandNameForRender(
    options.brandName && renderableText(options.brandName),
  );
  // Portrait canvases are half the width of 16:9, so the type has to come down
  // or the address wraps into the chrome we just reserved.
  const scale = aspect === '16:9' ? 1 : 0.78;
  const px = (n: number) => Math.round(n * scale);

  const node: any = {
    type: 'div',
    props: {
      style: {
        width: zone.width,
        height: zone.height,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'flex-end',
        paddingTop: zone.paddingTop,
        // Lift the lower-third card ~44px above the safe-zone floor so native
        // HTML5 <video> scrubber/controls never collide with listing specs.
        paddingBottom: zone.paddingBottom + 44,
        paddingLeft: zone.paddingX,
        paddingRight: zone.paddingX,
        color: 'white',
        fontFamily: 'Inter',
      },
      children: [
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
              background: 'rgba(20, 20, 30, 0.55)',
              borderRadius: 24,
              padding: `${px(40)}px ${px(56)}px`,
              border: '1px solid rgba(255,255,255,0.18)',
              maxWidth: zone.maxContentWidth,
            },
            children: [
              {
                type: 'div',
                props: {
                  style: {
                    fontSize: px(56),
                    fontWeight: 700,
                    lineHeight: 1.1,
                    letterSpacing: '-0.01em',
                  },
                  children: renderableText(meta.address),
                },
              },
              meta.city
                ? {
                    type: 'div',
                    props: {
                      style: { fontSize: px(28), opacity: 0.85, marginTop: 4 },
                      children: renderableText(meta.city),
                    },
                  }
                : null,
              {
                type: 'div',
                props: {
                  style: {
                    fontSize: px(40),
                    fontWeight: 700,
                    marginTop: px(18),
                    color: '#FFD580',
                  },
                  children: renderableText(
                    /\d/.test(meta.price)
                      ? meta.price + rentSuffix(meta.operationType, options.lang ?? 'en')
                      : meta.price,
                  ),
                },
              },
              stats
                ? {
                    type: 'div',
                    props: {
                      style: { fontSize: px(26), opacity: 0.92, marginTop: 8 },
                      children: stats,
                    },
                  }
                : null,
              brandName
                ? {
                    type: 'div',
                    props: {
                      style: {
                        fontSize: px(22),
                        opacity: 0.75,
                        marginTop: px(24),
                        textTransform: 'uppercase',
                        letterSpacing: '0.18em',
                      },
                      children: brandName,
                    },
                  }
                : null,
            ].filter(Boolean),
          },
        },
      ],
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

  let png = sharp(Buffer.from(svg)).png();

  const logo = await fitLogo(options.brandLogoPng, {
    width: Math.round((zone.width - 2 * zone.paddingX) * 0.4),
    height: px(110),
  });
  if (logo) {
    png = png.composite([
      {
        input: logo.png,
        top: Math.max(zone.paddingTop, 0),
        left: Math.max(zone.width - zone.paddingX - logo.width, 0),
      },
    ]);
  }
  return png.toBuffer();
}
