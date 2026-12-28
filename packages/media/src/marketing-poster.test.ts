import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import {
  ASPECT_DIMENSIONS,
  renderJustListedPoster,
  renderMarketingPoster,
  type MarketingPosterInput,
  type MarketingPosterFontPreset,
  type MarketingPosterTemplate,
  type MarketingVisualStyle,
} from './marketing-poster';

async function heroPhoto(): Promise<Buffer> {
  return sharp({
    create: { width: 1200, height: 900, channels: 3, background: '#2244aa' },
  }).jpeg().toBuffer();
}

async function channelSpread(png: Buffer): Promise<number> {
  const stats = await sharp(png).stats();
  return stats.channels
    .slice(0, 3)
    .reduce((max, channel) => Math.max(max, channel.max - channel.min), 0);
}

async function lowestRow(
  png: Buffer,
  matches: (r: number, g: number, b: number) => boolean,
): Promise<number> {
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let i = data.length - 3; i >= 0; i -= 3) {
    if (matches(data[i]!, data[i + 1]!, data[i + 2]!)) return Math.floor(i / 3 / info.width);
  }
  return -1;
}

const baseInput: Omit<MarketingPosterInput, 'heroPhoto'> = {
  lang: 'es',
  price: '$450,000',
  oldPrice: '$475,000',
  addressPublic: 'Palermo, Buenos Aires',
  stats: { beds: 3, baths: 2, m2: 85 },
  brandName: 'Maceo Realty',
  openHouseWhen: 'Sábado 15:00',
  brandHeadline: 'Vendé mejor con contenido que se ve premium',
  brandCta: 'Escribime para preparar tu próxima venta',
};

describe('renderMarketingPoster', () => {
  const templates: MarketingPosterTemplate[] = [
    'just_listed',
    'open_house',
    'price_improved',
    'just_sold',
    'brand_card',
  ];
  const aspects = Object.keys(ASPECT_DIMENSIONS) as Array<keyof typeof ASPECT_DIMENSIONS>;

  for (const template of templates) {
    for (const aspect of aspects) {
      it(`renders ${template} ${aspect} at exact dimensions`, async () => {
        const png = await renderMarketingPoster(
          { ...baseInput, heroPhoto: template === 'brand_card' ? undefined : await heroPhoto() },
          { template, aspect },
        );
        const meta = await sharp(png).metadata();
        expect(meta.format).toBe('png');
        expect(meta.width).toBe(ASPECT_DIMENSIONS[aspect].width);
        expect(meta.height).toBe(ASPECT_DIMENSIONS[aspect].height);
        expect(await channelSpread(png)).toBeGreaterThan(20);
      });
    }
  }

  // Same size and still colourful is not enough: the text renderer once laid the
  // panel out below the frame, cutting the price off, with every check passing.
  for (const template of templates) {
    for (const aspect of aspects) {
      it(`keeps the ${template} ${aspect} text panel inside the frame`, async () => {
        const png = await renderMarketingPoster(
          { ...baseInput, heroPhoto: await heroPhoto(), palette: { accent: '#ff00ff' } },
          { template, aspect },
        );
        const { height } = ASPECT_DIMENSIONS[aspect];
        const bottom = await lowestRow(png, (r, g, b) => r > 240 && g < 20 && b > 240);
        expect(bottom).toBeGreaterThan(height / 2);
        expect(bottom).toBeLessThan(height - 50);
      });
    }
  }

  it('degrades gracefully with optional fields missing', async () => {
    const png = await renderMarketingPoster(
      { heroPhoto: await heroPhoto(), lang: 'en' },
      { template: 'just_listed', aspect: '1x1' },
    );
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(1080);
  });

  it('keeps renderJustListedPoster as a compatibility wrapper', async () => {
    const png = await renderJustListedPoster(
      { heroPhoto: await heroPhoto(), lang: 'en' },
      { aspect: '4x5' },
    );
    const meta = await sharp(png).metadata();
    expect(meta.height).toBe(1350);
  });

  it('honors brand-card palette backgrounds without a hero photo', async () => {
    const png = await renderMarketingPoster(
      {
        ...baseInput,
        heroPhoto: undefined,
        lang: 'en',
        palette: {
          background: '#123456',
          surface: 'rgba(255,255,255,0.18)',
          accent: '#f4d06f',
          ink: '#ffffff',
        },
      },
      { template: 'brand_card', aspect: '1x1' },
    );

    const pixel = await sharp(png)
      .extract({ left: 4, top: 4, width: 1, height: 1 })
      .raw()
      .toBuffer();
    expect(pixel[0]).toBeGreaterThanOrEqual(10);
    expect(pixel[0]).toBeLessThanOrEqual(25);
    expect(pixel[1]).toBeGreaterThanOrEqual(40);
    expect(pixel[1]).toBeLessThanOrEqual(60);
    expect(pixel[2]).toBeGreaterThanOrEqual(70);
    expect(pixel[2]).toBeLessThanOrEqual(95);
    expect(await channelSpread(png)).toBeGreaterThan(20);
  });

  it.each([
    'editorial_luxury',
    'modern_brokerage',
    'warm_lifestyle',
    'direct_response',
  ] as MarketingVisualStyle[])('renders AI-directed %s creative', async (visualStyle) => {
    const png = await renderMarketingPoster(
      {
        ...baseInput,
        heroPhoto: await heroPhoto(),
        creative: {
          visualStyle,
          angle: visualStyle === 'direct_response' ? 'price_first' : 'lifestyle_first',
          headline: 'Balcony living in Palermo',
          subheadline: 'A polished launch creative for buyers scrolling fast.',
          featureBadge: 'Balcony + pool',
          proofLine: '3 bd · 2 ba · 120 m²',
        },
      },
      { template: 'just_listed', aspect: '4x5' },
    );
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(1080);
    expect(meta.height).toBe(1350);
    expect(await channelSpread(png)).toBeGreaterThan(20);
  });

  it.each([
    'inter',
    'editorial',
    'modern',
    'bold',
  ] as MarketingPosterFontPreset[])('renders %s font preset creative', async (fontPreset) => {
    const png = await renderMarketingPoster(
      {
        ...baseInput,
        heroPhoto: await heroPhoto(),
        creative: {
          visualStyle:
            fontPreset === 'bold'
              ? 'direct_response'
              : fontPreset === 'modern'
                ? 'modern_brokerage'
                : fontPreset === 'editorial'
                  ? 'editorial_luxury'
                  : 'warm_lifestyle',
          angle: fontPreset === 'bold' ? 'price_first' : 'lifestyle_first',
          fontPreset,
          headline: 'Designed campaign typography',
          subheadline: 'A polished post package with a distinct type voice.',
          featureBadge: 'Premium assets',
          proofLine: 'Ready to share',
        },
      },
      { template: 'just_listed', aspect: '1x1' },
    );
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(1080);
    expect(meta.height).toBe(1080);
    expect(await channelSpread(png)).toBeGreaterThan(20);
  });

  it('does not draw dark brand text on the darkened photo panels', async () => {
    const photo = await heroPhoto();
    const render = (text: string) =>
      renderMarketingPoster(
        { ...baseInput, heroPhoto: photo, palette: { accent: '#d6b062', background: '#ffffff', text } },
        { template: 'open_house', aspect: '1x1' },
      );
    expect((await render('#111111')).equals(await render('#ffffff'))).toBe(true);
  });
});
