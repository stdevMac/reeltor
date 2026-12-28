import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { ASPECT_DIMENSIONS } from './marketing-poster';
import {
  FLYER_TEMPLATE,
  renderFlyer,
  type FlyerAspect,
  type FlyerInput,
} from './flyer-poster';

async function heroPhoto(): Promise<Buffer> {
  return sharp({
    create: { width: 1200, height: 900, channels: 3, background: '#2244aa' },
  })
    .jpeg()
    .toBuffer();
}

const baseInput: Omit<FlyerInput, 'heroPhoto'> = {
  lang: 'es',
  price: '$450,000',
  addressPublic: 'Palermo, Buenos Aires',
  stats: { beds: 3, baths: 2, m2: 85 },
  description: 'Luminoso 3 ambientes con balcón y cochera en el corazón de Palermo.',
  headline: 'Recién publicado en Palermo',
  agentName: 'Mateo Iglesias',
  agentPhone: '+5491122334455',
  agentEmail: 'mateo@reeltor.local',
  brandName: 'Maceo Realty',
};

describe('renderFlyer', () => {
  const aspects = Object.keys(ASPECT_DIMENSIONS) as FlyerAspect[];

  it('exposes the listing_sheet template id', () => {
    expect(FLYER_TEMPLATE).toBe('listing_sheet');
  });

  for (const aspect of aspects) {
    it(`renders listing_sheet ${aspect} as a non-empty opaque PNG at exact dimensions`, async () => {
      const png = await renderFlyer(
        { ...baseInput, heroPhoto: await heroPhoto() },
        { aspect },
      );
      const meta = await sharp(png).metadata();
      expect(meta.format).toBe('png');
      expect(meta.width).toBe(ASPECT_DIMENSIONS[aspect].width);
      expect(meta.height).toBe(ASPECT_DIMENSIONS[aspect].height);
      expect(png.length).toBeGreaterThan(1000);
    });
  }

  it('degrades gracefully when hero photo and optional fields are missing', async () => {
    const png = await renderFlyer({ lang: 'en' }, { aspect: '1x1' });
    const meta = await sharp(png).metadata();
    expect(meta.width).toBe(1080);
    expect(png.length).toBeGreaterThan(1000);
  });

  it('embeds a scannable QR code for the public listing URL', async () => {
    const jsQR = (await import('jsqr')).default;
    const url = 'https://example.com/es-AR/p/depto-palermo';
    const png = await renderFlyer(
      { lang: 'es', price: 'USD 250.000', qrUrl: url },
      { aspect: '1x1' },
    );
    const { data, info } = await sharp(png)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decoded = jsQR(
      new Uint8ClampedArray(data),
      info.width,
      info.height,
    );
    expect(decoded?.data).toBe(url);
  });

  it('renders without a QR when no url is supplied', async () => {
    const png = await renderFlyer({ lang: 'en' }, { aspect: '1x1' });
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('paints the copy panel in the brand background so brand text stays readable', async () => {
    const png = await renderFlyer(
      { ...baseInput, palette: { background: '#ffffff', text: '#111111' } },
      { aspect: '1x1' },
    );
    const { data } = await sharp(png)
      .extract({ left: 10, top: 1060, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect([...data.subarray(0, 3)]).toEqual([255, 255, 255]);
  });
});
