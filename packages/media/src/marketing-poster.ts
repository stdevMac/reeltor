import satori from 'satori';
import sharp, { type OverlayOptions } from 'sharp';
import { loadOverlayFonts, type OverlayFonts } from './fonts';
import { statsLine as formatStats, type AreaUnit } from './overlay-stats';
import { fitLogo, renderableText } from './render-text';

export type MarketingPosterTemplate =
  | 'just_listed'
  | 'open_house'
  | 'price_improved'
  | 'just_sold'
  | 'brand_card';

export type PosterAspect = '1x1' | '4x5' | '9x16';
export type LegacyPosterAspect = '1:1' | '9:16';
export type MarketingVisualStyle =
  | 'editorial_luxury'
  | 'modern_brokerage'
  | 'warm_lifestyle'
  | 'direct_response';
export type MarketingCreativeAngle =
  | 'property_first'
  | 'lifestyle_first'
  | 'price_first'
  | 'proof_first'
  | 'event_first'
  | 'agent_brand';
export type MarketingPosterFontPreset =
  | 'inter'
  | 'editorial'
  | 'modern'
  | 'bold';

export const ASPECT_DIMENSIONS: Record<PosterAspect, { width: number; height: number }> = {
  '1x1': { width: 1080, height: 1080 },
  '4x5': { width: 1080, height: 1350 },
  '9x16': { width: 1080, height: 1920 },
};

export interface BrandPalette {
  primary?: string;
  accent?: string;
  background?: string;
  text?: string;
  surface?: string;
  ink?: string;
}

export interface MarketingPosterCreative {
  visualStyle?: MarketingVisualStyle;
  angle?: MarketingCreativeAngle;
  fontPreset?: MarketingPosterFontPreset;
  headline?: string;
  subheadline?: string;
  featureBadge?: string;
  proofLine?: string;
}

export interface MarketingPosterInput {
  heroPhoto?: Buffer;
  price?: string;
  oldPrice?: string;
  addressPublic?: string;
  stats?: { beds?: number; baths?: number; m2?: number };
  /** Market area unit from MARKET_PROFILES. Defaults to m². */
  areaUnit?: AreaUnit;
  brandName?: string;
  brandLogo?: Buffer;
  palette?: BrandPalette;
  lang: 'en' | 'es' | 'pt';
  openHouseWhen?: string;
  openHouseNote?: string;
  brandHeadline?: string;
  brandCta?: string;
  creative?: MarketingPosterCreative;
}

export type JustListedInput = MarketingPosterInput;

type RenderBlock = { kind: 'eyebrow' | 'title' | 'body' | 'muted'; text: string };

type StyleValue = string | number;
type SatoriFont = {
  name: string;
  data: Buffer;
  weight: 400 | 700;
  style: 'normal';
};
interface PosterFontFamilies {
  body: string;
  display: string;
  accent: string;
}
type SatoriChild = SatoriNode | string | number | null | false;
type SatoriNode = {
  type: 'div';
  props: {
    style?: Record<string, StyleValue>;
    children?: SatoriChild | SatoriChild[];
  };
};

const LABELS = {
  just_listed: { en: 'JUST LISTED', es: 'RECIÉN PUBLICADO', pt: 'RECÉM-LANÇADO' },
  open_house: { en: 'OPEN HOUSE', es: 'OPEN HOUSE', pt: 'VISITA ABERTA' },
  price_improved: { en: 'PRICE IMPROVED', es: 'NUEVO PRECIO', pt: 'NOVO PREÇO' },
  just_sold: { en: 'JUST SOLD', es: 'VENDIDA', pt: 'VENDIDO' },
  brand_card: { en: 'REAL ESTATE', es: 'INMOBILIARIA', pt: 'IMOBILIÁRIO' },
} as const;

const DEFAULT_ACCENT = '#FFD580';

function statsLine(input: MarketingPosterInput): string {
  const { stats } = input;
  if (!stats) return '';
  return formatStats(
    { beds: stats.beds, baths: stats.baths, sqm: stats.m2 || undefined },
    { lang: input.lang, areaUnit: input.areaUnit ?? 'm2' },
  );
}

function block(kind: RenderBlock['kind'], text?: string): RenderBlock[] {
  const trimmed = text && renderableText(text);
  return trimmed ? [{ kind, text: trimmed }] : [];
}

function templateBlocks(
  template: MarketingPosterTemplate,
  input: MarketingPosterInput,
): RenderBlock[] {
  const eyebrow = LABELS[template][input.lang];
  const stats = statsLine(input);

  switch (template) {
    case 'just_listed':
      return [
        { kind: 'eyebrow', text: eyebrow },
        ...block('title', input.price),
        ...block('body', input.addressPublic),
        ...block('muted', stats),
      ];
    case 'open_house':
      return [
        { kind: 'eyebrow', text: eyebrow },
        ...block('title', input.openHouseWhen),
        ...block('body', input.addressPublic),
        ...block('muted', input.openHouseNote),
      ];
    case 'price_improved':
      return [
        { kind: 'eyebrow', text: eyebrow },
        ...block('title', input.price),
        ...block('muted', input.oldPrice),
        ...block('body', input.addressPublic),
      ];
    case 'just_sold':
      return [
        { kind: 'eyebrow', text: eyebrow },
        ...block('title', input.addressPublic),
        ...block('body', input.brandCta),
      ];
    case 'brand_card':
      return [
        { kind: 'eyebrow', text: eyebrow },
        ...block('title', input.brandHeadline ?? input.brandName),
        ...block('body', input.brandCta),
        ...block('muted', input.brandName),
      ];
  }
}

function firstText(blocks: RenderBlock[], kind: RenderBlock['kind']): string {
  return blocks.find((item) => item.kind === kind)?.text ?? '';
}

function posterBlocks(
  template: MarketingPosterTemplate,
  input: MarketingPosterInput,
): RenderBlock[] {
  const fallback = templateBlocks(template, input);
  const creative = input.creative;
  if (!creative) return fallback;

  const title =
    creative.headline?.trim() ||
    firstText(fallback, 'title') ||
    firstText(fallback, 'body');
  const body =
    creative.subheadline?.trim() ||
    firstText(fallback, 'body') ||
    firstText(fallback, 'muted');
  const feature = creative.featureBadge?.trim() || firstText(fallback, 'muted');
  const proof =
    creative.proofLine?.trim() && creative.proofLine.trim() !== feature
      ? creative.proofLine.trim()
      : '';

  return [
    { kind: 'eyebrow', text: firstText(fallback, 'eyebrow') },
    ...block('title', title),
    ...block('body', body),
    ...block('muted', feature),
    ...block('muted', proof),
  ];
}

function visualStyleFor(
  template: MarketingPosterTemplate,
  input: MarketingPosterInput,
): MarketingVisualStyle {
  if (input.creative?.visualStyle) return input.creative.visualStyle;
  switch (template) {
    case 'price_improved':
      return 'direct_response';
    case 'open_house':
      return 'modern_brokerage';
    case 'brand_card':
      return 'modern_brokerage';
    case 'just_sold':
      return 'editorial_luxury';
    case 'just_listed':
      return 'warm_lifestyle';
  }
}

function defaultFontPresetForStyle(
  style: MarketingVisualStyle,
): MarketingPosterFontPreset {
  switch (style) {
    case 'editorial_luxury':
      return 'editorial';
    case 'modern_brokerage':
      return 'modern';
    case 'direct_response':
      return 'bold';
    case 'warm_lifestyle':
      return 'inter';
  }
}

function posterFontFamilies(
  fonts: OverlayFonts,
  style: MarketingVisualStyle,
  requested?: MarketingPosterFontPreset,
): PosterFontFamilies {
  const preset = requested ?? defaultFontPresetForStyle(style);
  switch (preset) {
    case 'editorial':
      return fonts.display
        ? {
            body: 'Inter',
            display: 'Prata',
            accent: fonts.modern ? 'Barlow Condensed' : 'Inter',
          }
        : { body: 'Inter', display: 'Inter', accent: 'Inter' };
    case 'modern':
      return fonts.modern
        ? {
            body: 'Barlow Condensed',
            display: 'Barlow Condensed',
            accent: 'Barlow Condensed',
          }
        : { body: 'Inter', display: 'Inter', accent: 'Inter' };
    case 'bold':
      return fonts.impact
        ? { body: 'Inter', display: 'Archivo Black', accent: 'Archivo Black' }
        : { body: 'Inter', display: 'Inter', accent: 'Inter' };
    case 'inter':
      return { body: 'Inter', display: 'Inter', accent: 'Inter' };
  }
}

function satoriFontFaces(fonts: OverlayFonts): SatoriFont[] {
  const faces: SatoriFont[] = [
    { name: 'Inter', data: fonts.regular, weight: 400, style: 'normal' },
    { name: 'Inter', data: fonts.bold, weight: 700, style: 'normal' },
  ];
  if (fonts.display) {
    faces.push(
      {
        name: 'Prata',
        data: fonts.display,
        weight: 400,
        style: 'normal',
      },
      {
        name: 'Prata',
        data: fonts.displayBold ?? fonts.display,
        weight: 700,
        style: 'normal',
      },
    );
  }
  if (fonts.modern) {
    faces.push(
      {
        name: 'Barlow Condensed',
        data: fonts.modern,
        weight: 400,
        style: 'normal',
      },
      {
        name: 'Barlow Condensed',
        data: fonts.modernBold ?? fonts.modern,
        weight: 700,
        style: 'normal',
      },
    );
  }
  if (fonts.impact) {
    faces.push(
      {
        name: 'Archivo Black',
        data: fonts.impact,
        weight: 400,
        style: 'normal',
      },
      {
        name: 'Archivo Black',
        data: fonts.impactBold ?? fonts.impact,
        weight: 700,
        style: 'normal',
      },
    );
  }
  return faces;
}

function titleFontSize(
  text: string,
  isTall: boolean,
  style: MarketingVisualStyle,
): number {
  const base =
    style === 'direct_response'
      ? isTall
        ? 94
        : 86
      : style === 'editorial_luxury'
        ? isTall
          ? 86
          : 78
        : style === 'warm_lifestyle'
          ? isTall
            ? 74
            : 66
          : isTall
            ? 76
            : 68;
  if (text.length > 52) return Math.max(base - 26, isTall ? 54 : 48);
  if (text.length > 36) return base - 16;
  return base;
}

function mutedStyle(args: {
  accent: string;
  textColor: string;
  isTall: boolean;
  style: MarketingVisualStyle;
}): Record<string, StyleValue> {
  const { accent, textColor, isTall, style } = args;
  if (style === 'warm_lifestyle') {
    return {
      alignSelf: 'flex-start',
      background: '#151515',
      borderRadius: 999,
      color: '#ffffff',
      fontSize: isTall ? 26 : 23,
      fontWeight: 700,
      lineHeight: 1.22,
      padding: '11px 18px',
      maxWidth: 820,
    };
  }
  if (style === 'direct_response') {
    return {
      alignSelf: 'flex-start',
      background: accent,
      borderRadius: 0,
      color: '#111111',
      fontSize: isTall ? 30 : 26,
      fontWeight: 700,
      lineHeight: 1.15,
      padding: '12px 18px',
      maxWidth: 860,
    };
  }
  return {
    alignSelf: 'flex-start',
    border: `1px solid ${accent}`,
    borderRadius: style === 'modern_brokerage' ? 8 : 999,
    color: textColor,
    fontSize: isTall ? 28 : 24,
    fontWeight: 700,
    lineHeight: 1.24,
    opacity: 0.92,
    padding: '10px 16px',
    maxWidth: 820,
  };
}

function renderBlockNode(
  block: RenderBlock,
  accent: string,
  textColor: string,
  isTall: boolean,
  style: MarketingVisualStyle,
  fonts: PosterFontFamilies,
): SatoriNode {
  const common = {
    margin: 0,
    color: textColor,
  };

  switch (block.kind) {
    case 'eyebrow':
      return {
        type: 'div',
        props: {
          style: {
            ...common,
            display: 'flex',
            alignItems: 'center',
            gap: style === 'direct_response' ? 12 : 16,
            fontSize:
              style === 'direct_response' ? (isTall ? 34 : 30) : isTall ? 28 : 24,
            fontWeight: 700,
            fontFamily: fonts.accent,
            letterSpacing: 0,
            textTransform: 'uppercase',
            // A dark accent cannot be read where the text itself has to be light.
            color:
              style === 'warm_lifestyle' || (isDarkHex(accent) && !isDarkHex(textColor))
                ? textColor
                : accent,
          },
          children: [
            {
              type: 'div',
              props: {
                style: {
                  width:
                    style === 'direct_response'
                      ? isTall
                        ? 96
                        : 82
                      : isTall
                        ? 74
                        : 62,
                  height: style === 'direct_response' ? 8 : 4,
                  background: style === 'warm_lifestyle' ? '#151515' : accent,
                },
              },
            },
            block.text,
          ],
        },
      };
    case 'title':
      return {
        type: 'div',
        props: {
          style: {
            ...common,
            fontSize: titleFontSize(block.text, isTall, style),
            fontWeight: 700,
            fontFamily: fonts.display,
            lineHeight: style === 'direct_response' ? 0.94 : 1.02,
            maxWidth: isTall ? 900 : 860,
            textTransform: style === 'direct_response' ? 'uppercase' : 'none',
          },
          children: block.text,
        },
      };
    case 'body':
      return {
        type: 'div',
        props: {
          style: {
            ...common,
            fontSize:
              style === 'direct_response'
                ? isTall
                  ? 40
                  : 34
                : isTall
                  ? 36
                  : 32,
            lineHeight: 1.18,
            fontFamily: fonts.body,
            opacity: 0.96,
            maxWidth: isTall ? 840 : 780,
          },
          children: block.text,
        },
      };
    case 'muted':
      return {
        type: 'div',
        props: {
          style: {
            ...common,
            ...mutedStyle({ accent, textColor, isTall, style }),
            fontFamily: fonts.accent,
          },
          children: block.text,
        },
      };
  }
}

function backgroundFor(args: {
  style: MarketingVisualStyle;
  hasPhoto: boolean;
  hasPaletteBackground: boolean;
}): string {
  const { style, hasPhoto, hasPaletteBackground } = args;
  if (!hasPhoto) {
    if (hasPaletteBackground) {
      return 'linear-gradient(to bottom, rgba(0,0,0,0.03) 0%, rgba(0,0,0,0.10) 100%)';
    }
    switch (style) {
      case 'warm_lifestyle':
        return 'linear-gradient(135deg, #f4eee4 0%, #151515 100%)';
      case 'direct_response':
        return 'linear-gradient(135deg, #121212 0%, #2b2b2b 58%, #f4d06f 100%)';
      case 'modern_brokerage':
        return 'linear-gradient(135deg, #111827 0%, #263548 100%)';
      case 'editorial_luxury':
        return 'linear-gradient(135deg, #07090e 0%, #2c241b 100%)';
    }
  }
  switch (style) {
    case 'warm_lifestyle':
      return 'linear-gradient(to bottom, rgba(0,0,0,0.28) 0%, rgba(0,0,0,0.02) 34%, rgba(245,238,226,0.78) 70%, rgba(245,238,226,0.98) 100%)';
    case 'direct_response':
      return 'linear-gradient(to bottom, rgba(0,0,0,0.54) 0%, rgba(0,0,0,0.10) 38%, rgba(0,0,0,0.72) 70%, rgba(0,0,0,0.96) 100%)';
    case 'modern_brokerage':
      return 'linear-gradient(to bottom, rgba(6,10,16,0.58) 0%, rgba(6,10,16,0.12) 38%, rgba(6,10,16,0.72) 100%)';
    case 'editorial_luxury':
      return 'linear-gradient(to bottom, rgba(0,0,0,0.46) 0%, rgba(0,0,0,0.02) 30%, rgba(0,0,0,0.32) 58%, rgba(7,9,14,0.94) 100%)';
  }
}

function isDarkHex(color: string): boolean {
  const hex = color.replace('#', '');
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16));
  return 0.299 * r! + 0.587 * g! + 0.114 * b! < 128;
}

function contentSurfaceStyle(args: {
  style: MarketingVisualStyle;
  accent: string;
  isTall: boolean;
}): Record<string, StyleValue> {
  const { style, accent, isTall } = args;
  const base: Record<string, StyleValue> = {
    display: 'flex',
    flexDirection: 'column',
    gap: isTall ? 14 : 12,
    marginTop: 'auto',
    maxWidth: isTall ? 920 : 900,
  };
  switch (style) {
    case 'warm_lifestyle':
      return {
        ...base,
        background: '#f4eee4',
        borderLeft: `12px solid ${accent}`,
        color: '#151515',
        marginLeft: isTall ? '-18px' : '-8px',
        marginRight: isTall ? '-18px' : '0px',
        padding: isTall ? '34px 34px 36px' : '30px 34px',
      };
    case 'modern_brokerage':
      return {
        ...base,
        background: 'rgba(8, 13, 22, 0.78)',
        border: `2px solid rgba(255,255,255,0.24)`,
        borderLeft: `12px solid ${accent}`,
        padding: isTall ? '38px 40px' : '34px 38px',
      };
    case 'direct_response':
      return {
        ...base,
        background: 'rgba(0,0,0,0.78)',
        borderTop: `14px solid ${accent}`,
        padding: isTall ? '38px 34px 34px' : '34px',
      };
    case 'editorial_luxury':
      return {
        ...base,
        borderLeft: `6px solid ${accent}`,
        paddingLeft: isTall ? 30 : 26,
      };
  }
}

function renderNode(args: {
  width: number;
  height: number;
  blocks: RenderBlock[];
  accent: string;
  input: MarketingPosterInput;
  hasPhoto: boolean;
  hasLogo: boolean;
  style: MarketingVisualStyle;
  fontFamilies: PosterFontFamilies;
}): SatoriNode {
  const {
    width,
    height,
    blocks,
    accent,
    input,
    hasPhoto,
    hasLogo,
    style,
    fontFamilies,
  } = args;
  const isTall = height > width;
  const padding = isTall ? '74px 58px' : '64px';
  const ink = input.palette?.ink ?? input.palette?.text ?? '#ffffff';
  // Brand text is chosen for the brand background. Photos and most panels are
  // darkened instead, so a dark brand text would disappear on them.
  const lightInk = isDarkHex(ink) ? '#ffffff' : ink;
  const onBrandBackground = !hasPhoto && Boolean(input.palette?.background);
  const textColor = onBrandBackground
    ? ink
    : style === 'warm_lifestyle' && !hasPhoto
      ? '#151515'
      : lightInk;
  const contentTextColor =
    style === 'warm_lifestyle'
      ? '#151515'
      : style === 'editorial_luxury'
        ? textColor
        : lightInk;

  const brandName = input.brandName && renderableText(input.brandName);
  const brandFallback =
    brandName && !hasLogo
      ? {
          type: 'div' as const,
          props: {
            style: {
              alignSelf: 'flex-start',
              color: textColor,
              fontSize: 24,
              fontWeight: 700,
              fontFamily: fontFamilies.accent,
              letterSpacing: 0,
              opacity: 0.82,
              textTransform: 'uppercase',
            },
            children: brandName,
          },
        }
      : null;

  return {
    type: 'div',
    props: {
      style: {
        width,
        height,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'space-between',
        fontFamily: fontFamilies.body,
        color: textColor,
        backgroundImage: backgroundFor({
          style,
          hasPhoto,
          hasPaletteBackground: Boolean(input.palette?.background),
        }),
        padding,
      },
      children: [
        brandFallback ?? {
          type: 'div',
          props: {
            style: { width: 1, height: 1 },
          },
        },
        {
          type: 'div',
          props: {
            style: {
              ...contentSurfaceStyle({ style, accent, isTall }),
            },
            children: [
              ...blocks.map((item) =>
                renderBlockNode(
                  item,
                  accent,
                  contentTextColor,
                  isTall,
                  style,
                  fontFamilies,
                ),
              ),
            ].filter(Boolean),
          },
        },
      ],
    },
  };
}

export async function renderMarketingPoster(
  input: MarketingPosterInput,
  opts: { template: MarketingPosterTemplate; aspect: PosterAspect },
): Promise<Buffer> {
  const fonts = await loadOverlayFonts();
  const dims = ASPECT_DIMENSIONS[opts.aspect];
  const accent = input.palette?.accent ?? input.palette?.primary ?? DEFAULT_ACCENT;
  const photo = input.heroPhoto
    ? await sharp(input.heroPhoto)
        .rotate()
        .resize({
          width: dims.width,
          height: dims.height,
          fit: 'cover',
          position: sharp.strategy.attention,
        })
        .modulate({ saturation: 1.08, brightness: 0.98 })
        .sharpen({ sigma: 0.8 })
        .toBuffer()
    : await sharp({
        create: {
          width: dims.width,
          height: dims.height,
          channels: 3,
          background: input.palette?.background ?? '#171717',
        },
      })
        .png()
        .toBuffer();
  const style = visualStyleFor(opts.template, input);
  const fontFamilies = posterFontFamilies(
    fonts,
    style,
    input.creative?.fontPreset,
  );
  // An unreadable logo falls back to the wordmark instead of failing the poster.
  const logo = await fitLogo(input.brandLogo, {
    width: Math.round(dims.width * 0.45),
    height: 96,
  });
  const blocks = posterBlocks(opts.template, input);
  const node = renderNode({
    ...dims,
    blocks,
    accent,
    input,
    hasPhoto: Boolean(input.heroPhoto),
    hasLogo: Boolean(logo),
    style,
    fontFamilies,
  }) as unknown as Parameters<typeof satori>[0];
  const svg = await satori(node, {
    width: dims.width,
    height: dims.height,
    fonts: satoriFontFaces(fonts),
  });

  const composites: OverlayOptions[] = [{ input: Buffer.from(svg), top: 0, left: 0 }];

  if (logo) {
    composites.push({
      input: logo.png,
      top: 64,
      left: Math.max(dims.width - 64 - logo.width, 0),
    });
  }

  return sharp(photo).composite(composites).png().toBuffer();
}

export async function renderJustListedPoster(
  input: MarketingPosterInput,
  opts: { aspect: LegacyPosterAspect | PosterAspect },
): Promise<Buffer> {
  const aspect = opts.aspect === '1:1' ? '1x1' : opts.aspect === '9:16' ? '9x16' : opts.aspect;
  return renderMarketingPoster(input, { template: 'just_listed', aspect });
}
