import satori from 'satori';
import sharp from 'sharp';
import type { AgentCard } from './types';
import {
  type ClosingTemplate,
  type ClosingAspect,
  DEFAULT_CLOSING_TEMPLATE,
  ASPECT_DIMENSIONS,
  TEMPLATE_STYLES,
  CLOSING_CTA,
} from './closing-templates';
import type { Lang } from './voiceover-i18n';
import { loadOverlayFonts } from './fonts';
import { clipBrandNameForRender } from './brand-name';
import { renderableText } from './render-text';

function initial(name: string): string {
  // Code points, not UTF-16 units, so a name can never yield half a character.
  return ([...name][0] ?? '').toUpperCase();
}

export interface ClosingCardOptions {
  template?: ClosingTemplate;
  aspect?: ClosingAspect;
  lang?: Lang;
}

export async function renderClosingCardPng(
  card: AgentCard,
  opts: ClosingCardOptions = {},
): Promise<Buffer> {
  const fonts = await loadOverlayFonts();
  const template = opts.template ?? DEFAULT_CLOSING_TEMPLATE;
  const aspect = opts.aspect ?? '16:9';
  const style = TEMPLATE_STYLES[template];
  const { width, height } = ASPECT_DIMENSIONS[aspect];
  const accent = card.primaryColor ?? style.accent;
  const portraitish = height >= width;
  const displayName = renderableText(card.displayName);

  let avatarPng: Buffer | undefined;
  if (card.avatarPng) {
    try { avatarPng = await sharp(card.avatarPng).rotate().png().toBuffer(); }
    catch { avatarPng = undefined; }
  }

  const contactParts: string[] = [];
  if (card.phone) contactParts.push(card.phone);
  if (card.email) contactParts.push(card.email);
  const contactLine = contactParts.join('  ·  ');

  const avatarNode: any = avatarPng
    ? {
        type: 'img',
        props: {
          src: `data:image/png;base64,${avatarPng.toString('base64')}`,
          style: {
            width: 150,
            height: 150,
            borderRadius: 75,
            objectFit: 'cover',
            border: `4px solid ${accent}`,
          },
        },
      }
    : {
        type: 'div',
        props: {
          style: {
            width: 150,
            height: 150,
            borderRadius: 75,
            background: accent,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
            fontSize: 68,
            fontWeight: 700,
            color: '#12121c',
          },
          children: initial(displayName),
        },
      };

  const children: any[] = [
    avatarNode,
    {
      type: 'div',
      props: {
        style: {
          fontSize: 52,
          fontWeight: 700,
          color: style.textColor,
          marginTop: 28,
          letterSpacing: '-0.01em',
          lineHeight: 1.1,
          textAlign: 'center',
        },
        children: displayName,
      },
    },
  ];

  const brandName = clipBrandNameForRender(
    card.brandName && renderableText(card.brandName),
  );
  if (brandName) {
    children.push({
      type: 'div',
      props: {
        style: {
          fontSize: 26,
          color: style.mutedColor,
          marginTop: 10,
          textTransform: 'uppercase',
          letterSpacing: '0.18em',
          textAlign: 'center',
        },
        children: brandName,
      },
    });
  }

  children.push({
    type: 'div',
    props: {
      style: {
        fontSize: 26,
        color: style.textColor,
        marginTop: 18,
        textAlign: 'center',
      },
      children: contactLine,
    },
  });

  children.push({
    type: 'div',
    props: {
      style: {
        fontSize: 34,
        fontWeight: 700,
        color: accent,
        marginTop: 34,
        letterSpacing: '0.02em',
        textAlign: 'center',
      },
      children: CLOSING_CTA[opts.lang ?? 'en'],
    },
  });

  const panelMaxWidth = Math.round(width * (portraitish ? 0.86 : 0.55));

  const node: any = {
    type: 'div',
    props: {
      style: {
        width,
        height,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        background: style.background, // OPAQUE — no property shows through
        fontFamily: 'Inter',
      },
      children: [
        {
          type: 'div',
          props: {
            style: {
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              justifyContent: 'center',
              background: style.panelBackground,
              border: style.panelBorder,
              borderRadius: 36,
              padding: portraitish ? '72px 56px' : '64px 96px',
              maxWidth: panelMaxWidth,
            },
            children,
          },
        },
      ],
    },
  };

  const svg = await satori(node, {
    width,
    height,
    fonts: [
      { name: 'Inter', data: fonts.regular, weight: 400, style: 'normal' },
      { name: 'Inter', data: fonts.bold, weight: 700, style: 'normal' },
    ],
  });

  // Flatten onto an opaque background so the PNG has no alpha channel at all.
  return sharp(Buffer.from(svg))
    .flatten({ background: '#000000' })
    .png()
    .toBuffer();
}
