// WIRED 2026-07-24 (media output and distribution plan): the listing-sheet
// flyer is reachable from POST /api/listings/[id]/flyer. It is a pure satori +
// sharp render with no provider call, so it costs no credit and is bundled.
import satori from 'satori';
import sharp from 'sharp';
import * as QRCode from 'qrcode';
import { loadOverlayFonts } from './fonts';
import { statsLine as formatStats, type AreaUnit } from './overlay-stats';
import { fitLogo, renderableText } from './render-text';
import {
  ASPECT_DIMENSIONS,
  type BrandPalette,
  type PosterAspect,
} from './marketing-poster';

export type FlyerAspect = PosterAspect; // '1x1' | '4x5' | '9x16'
export type FlyerLang = 'en' | 'es' | 'pt';

/** The only flyer template in Wave 2: a dense single-listing sheet. */
export const FLYER_TEMPLATE = 'listing_sheet';

const EYEBROW: Record<FlyerLang, string> = {
  en: 'JUST LISTED',
  es: 'RECIÉN PUBLICADO',
  pt: 'RECÉM-LANÇADO',
};

const DEFAULT_ACCENT = '#FFD580';

export interface FlyerInput {
  heroPhoto?: Buffer;
  /** Localized uppercase tag; defaults from `lang` when omitted. */
  eyebrow?: string;
  /** One-line tagline (zero-COGS static copy from lib/marketing/flyer.ts). */
  headline?: string;
  price?: string;
  addressPublic?: string;
  stats?: { beds?: number; baths?: number; m2?: number };
  /** Market area unit from MARKET_PROFILES. Defaults to m². */
  areaUnit?: AreaUnit;
  /** Short description line; callers should pre-truncate. */
  description?: string;
  agentName?: string;
  agentPhone?: string;
  agentEmail?: string;
  brandName?: string;
  brandLogo?: Buffer;
  palette?: BrandPalette;
  lang: FlyerLang;
  /** Public listing URL encoded as a QR in the footer when present. */
  qrUrl?: string;
}

type SatoriNode = { type: string; props: Record<string, unknown> };

function statsLine(input: FlyerInput): string {
  const { stats } = input;
  if (!stats) return '';
  return formatStats(
    { beds: stats.beds, baths: stats.baths, sqm: stats.m2 || undefined },
    { lang: input.lang, areaUnit: input.areaUnit ?? 'm2' },
  );
}

function textNode(
  text: string,
  style: Record<string, string | number>,
): SatoriNode {
  return { type: 'div', props: { style: { margin: 0, ...style }, children: renderableText(text) } };
}

export async function renderFlyer(
  input: FlyerInput,
  opts: { aspect: FlyerAspect },
): Promise<Buffer> {
  const fonts = await loadOverlayFonts();
  const dims = ASPECT_DIMENSIONS[opts.aspect];
  const accent = input.palette?.accent ?? input.palette?.primary ?? DEFAULT_ACCENT;
  const background = input.palette?.background ?? '#12121c';
  // Brand text is chosen to read on the brand background, so the copy panel uses it too.
  const surface = input.palette?.surface ?? input.palette?.background ?? '#1c1c28';
  const textColor = input.palette?.ink ?? input.palette?.text ?? '#ffffff';

  const heroBandHeight = Math.round(dims.height * 0.56);
  // The hero gives way when the copy is long. At a fixed height the footer (and
  // its QR code) was pushed off the bottom of the canvas.
  const heroBand = {
    display: 'flex',
    width: dims.width,
    height: heroBandHeight,
    flexShrink: 1,
    minHeight: 0,
    overflow: 'hidden',
  };
  let heroNode: SatoriNode;
  if (input.heroPhoto) {
    const resized = await sharp(input.heroPhoto)
      .rotate()
      .resize({ width: dims.width, height: heroBandHeight, fit: 'cover', position: 'centre' })
      .jpeg({ quality: 82 })
      .toBuffer();
    heroNode = {
      type: 'div',
      props: {
        style: { ...heroBand, alignItems: 'center', justifyContent: 'center' },
        children: {
          type: 'img',
          props: {
            src: `data:image/jpeg;base64,${resized.toString('base64')}`,
            style: { width: dims.width, height: heroBandHeight, flexShrink: 0 },
          },
        },
      },
    };
  } else {
    heroNode = {
      type: 'div',
      props: { style: { ...heroBand, background: accent } },
    };
  }

  const logo = await fitLogo(input.brandLogo, { width: 300, height: 56 });
  const logoNode: SatoriNode | null = logo
    ? {
        type: 'img',
        props: {
          src: `data:image/png;base64,${logo.png.toString('base64')}`,
          style: { width: logo.width, height: logo.height },
        },
      }
    : null;

  const sheetChildren: SatoriNode[] = [
    textNode(input.eyebrow ?? EYEBROW[input.lang], {
      color: accent,
      fontSize: 26,
      fontWeight: 700,
      letterSpacing: '0.2em',
      textTransform: 'uppercase',
    }),
  ];
  if (input.headline)
    sheetChildren.push(
      textNode(input.headline, { color: textColor, fontSize: 38, fontWeight: 700, lineHeight: 1.12, maxWidth: dims.width - 112 }),
    );
  if (input.price)
    sheetChildren.push(textNode(input.price, { color: textColor, fontSize: 64, fontWeight: 700, lineHeight: 1.0 }));
  if (input.addressPublic)
    sheetChildren.push(textNode(input.addressPublic, { color: textColor, fontSize: 32, opacity: 0.92 }));
  const stats = statsLine(input);
  if (stats) sheetChildren.push(textNode(stats, { color: textColor, opacity: 0.72, fontSize: 28 }));
  if (input.description)
    sheetChildren.push(
      textNode(input.description, { color: textColor, opacity: 0.72, fontSize: 26, lineHeight: 1.3, maxWidth: dims.width - 112 }),
    );

  const footerLeft: SatoriNode[] = [];
  if (logoNode) footerLeft.push(logoNode);
  else if (input.brandName)
    footerLeft.push(
      textNode(input.brandName, { color: textColor, fontSize: 24, fontWeight: 700, letterSpacing: '0.12em', textTransform: 'uppercase' }),
    );

  const contactBits: string[] = [];
  if (input.agentPhone) contactBits.push(input.agentPhone);
  if (input.agentEmail) contactBits.push(input.agentEmail);
  const footerRight: SatoriNode[] = [];
  if (input.agentName) footerRight.push(textNode(input.agentName, { color: textColor, fontSize: 26, fontWeight: 700 }));
  if (contactBits.length) footerRight.push(textNode(contactBits.join('  ·  '), { color: textColor, opacity: 0.72, fontSize: 22 }));

  let qrNode: SatoriNode | null = null;
  if (input.qrUrl) {
    try {
      const qrDataUrl = await QRCode.toDataURL(input.qrUrl, {
        margin: 1,
        width: 220,
        color: { dark: '#000000', light: '#ffffff' },
      });
      qrNode = {
        type: 'img',
        props: {
          src: qrDataUrl,
          style: { width: 132, height: 132, flexShrink: 0, borderRadius: 8 },
        },
      };
    } catch {
      qrNode = null;
    }
  }

  const footer: SatoriNode = {
    type: 'div',
    props: {
      style: {
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'flex-end',
        marginTop: 'auto',
        borderTop: '1px solid rgba(128,128,128,0.4)',
        paddingTop: 24,
      },
      children: [
        { type: 'div', props: { style: { display: 'flex', flexDirection: 'column', justifyContent: 'flex-end' }, children: footerLeft } },
        ...(qrNode ? [qrNode] : []),
        { type: 'div', props: { style: { display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }, children: footerRight } },
      ],
    },
  };

  const node = {
    type: 'div',
    props: {
      style: { width: dims.width, height: dims.height, display: 'flex', flexDirection: 'column', background, fontFamily: 'Inter' },
      children: [
        heroNode,
        {
          type: 'div',
          props: {
            style: { display: 'flex', flexDirection: 'column', gap: 14, flexGrow: 1, flexShrink: 0, background: surface, padding: '48px 56px' },
            children: [...sheetChildren, footer],
          },
        },
      ],
    },
  } as unknown as Parameters<typeof satori>[0];

  const svg = await satori(node, {
    width: dims.width,
    height: dims.height,
    fonts: [
      { name: 'Inter', data: fonts.regular, weight: 400, style: 'normal' },
      { name: 'Inter', data: fonts.bold, weight: 700, style: 'normal' },
    ],
  });

  // Flatten onto an opaque background so the PNG carries no alpha (no see-through).
  return sharp(Buffer.from(svg)).flatten({ background: '#000000' }).png().toBuffer();
}
