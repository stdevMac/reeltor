import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import jsQR from 'jsqr';
import { renderableText, fitLogo } from '../src/render-text';
import { renderMarketingPoster } from '../src/marketing-poster';
import { renderFlyer } from '../src/flyer-poster';
import { renderBrandOverlayPng } from '../src/brand-overlay';
import { renderOverlayPng } from '../src/overlay';
import { renderClosingCardPng } from '../src/closing-card';
import { OVERLAY_SAFE_ZONES } from '../src/overlay-safe-zones';

const solid = (width: number, height: number, background: string) =>
  sharp({ create: { width, height, channels: 4, background } }).png().toBuffer();

const NOT_AN_IMAGE = Buffer.from('not an image');

describe('renderableText', () => {
  it('drops emoji sequences and keeps accents, markup and trademark signs', () => {
    expect(renderableText('🏡 Casa <Ñ> & "Co"® 👨‍👩‍👧 5️⃣ 🇦🇷 😀')).toBe('Casa <Ñ> & "Co"® 5');
    expect(renderableText('🏡')).toBe('');
  });
});

describe('uploaded logos', () => {
  it('fits a very wide logo inside the box', async () => {
    const logo = await fitLogo(await solid(4000, 200, '#2980b9'), { width: 400, height: 96 });
    expect(logo).toMatchObject({ width: 400, height: 20 });
  });

  it.each([
    ['wide', () => solid(4000, 200, '#2980b9')],
    ['corrupt', async () => NOT_AN_IMAGE],
  ])('never fails a render on a %s logo', async (_name, make) => {
    const logo = await make();
    const poster = await renderMarketingPoster(
      { lang: 'es', price: 'USD 1', brandName: 'ACME', brandLogo: logo },
      { template: 'just_listed', aspect: '1x1' },
    );
    expect((await sharp(poster).metadata()).width).toBe(1080);
    const brand = await renderBrandOverlayPng({
      aspect: '9:16',
      brandName: 'ACME',
      brandLogoPng: logo,
    });
    expect((await sharp(brand!).metadata()).width).toBe(1080);
    await expect(
      renderOverlayPng({ address: 'A', price: 'USD 1' }, { brandLogoPng: logo }),
    ).resolves.toBeInstanceOf(Buffer);
  });

  it('shows the wordmark when the poster logo is unreadable', async () => {
    const base = { lang: 'es' as const, price: 'USD 1', brandName: 'ACME' };
    const opts = { template: 'just_listed' as const, aspect: '1x1' as const };
    const plain = await renderMarketingPoster(base, opts);
    const corrupt = await renderMarketingPoster({ ...base, brandLogo: NOT_AN_IMAGE }, opts);
    expect(corrupt.equals(plain)).toBe(true);
  });

  it.each(['9:16', '1:1'] as const)(
    'keeps the %s brand logo out of the lower third used by the listing card',
    async (aspect) => {
      const png = await renderBrandOverlayPng({
        aspect,
        brandLogoPng: await solid(300, 200, '#ff0000'),
      });
      const zone = OVERLAY_SAFE_ZONES[aspect];
      const { data, info } = await sharp(png!)
        .extract({
          left: 0,
          top: Math.round(zone.height / 2),
          width: zone.width,
          height: Math.floor(zone.height / 2),
        })
        .raw()
        .toBuffer({ resolveWithObject: true });
      let painted = 0;
      for (let i = 3; i < data.length; i += info.channels) if (data[i]) painted++;
      expect(painted).toBe(0);
    },
  );
});

describe('localized poster stats', () => {
  it.each([
    ['es', undefined, '3 dorm · 2 baños · 1.250 m²'],
    ['pt', undefined, '3 quartos · 2 banheiros · 1.250 m²'],
    ['en', 'sqft', '3 bd · 2 ba · 13,455 ft²'],
  ] as const)('draws the %s wording', async (lang, areaUnit, expected) => {
    const creative = { headline: 'X', subheadline: 'Y' };
    const opts = { template: 'just_listed' as const, aspect: '1x1' as const };
    const fromStats = await renderMarketingPoster(
      { lang, areaUnit, creative, stats: { beds: 3, baths: 2, m2: 1250 } },
      opts,
    );
    const literal = await renderMarketingPoster(
      { lang, creative: { ...creative, featureBadge: expected } },
      opts,
    );
    expect(fromStats.equals(literal)).toBe(true);
  });
});

describe('flyer layout with long copy', () => {
  const long =
    'Excepcional semipiso con balcón aterrazado, cochera y vista abierta al Río de la Plata en Núñez';
  const qrUrl = 'https://example.com/es-AR/p/pena-2450';

  it.each(['1x1', '4x5'] as const)('keeps the QR on the %s canvas and scannable', async (aspect) => {
    const png = await renderFlyer(
      {
        lang: 'es',
        heroPhoto: await sharp(await solid(1600, 1200, '#2244aa')).jpeg().toBuffer(),
        headline: long,
        price: 'USD 280.000',
        addressPublic: long,
        stats: { beds: 3, baths: 2, m2: 1250 },
        description: `${long}. ${long}.`.slice(0, 180),
        agentName: 'Sofía Núñez',
        agentPhone: '+5491155551234',
        agentEmail: 'sofia@example.com',
        brandLogo: await solid(4000, 200, '#2980b9'),
        qrUrl,
      },
      { aspect },
    );
    const { data, info } = await sharp(png)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decoded = jsQR(new Uint8ClampedArray(data), info.width, info.height);
    expect(decoded?.data).toBe(qrUrl);
  });

  it('turns an EXIF-rotated hero photo upright', async () => {
    // Stored sideways: left half red, right half blue, orientation 6 (rotate 90
    // clockwise to view), so the upright photo is red on top.
    const sideways = await sharp({
      create: { width: 800, height: 800, channels: 3, background: '#0000ff' },
    })
      .composite([{ input: await solid(400, 800, '#ff0000'), left: 0, top: 0 }])
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const png = await renderFlyer({ lang: 'en', heroPhoto: sideways }, { aspect: '4x5' });
    const { data } = await sharp(png)
      .extract({ left: 900, top: 20, width: 1, height: 1 })
      .raw()
      .toBuffer({ resolveWithObject: true });
    expect(data[0]!).toBeGreaterThan(200);
    expect(data[2]!).toBeLessThan(60);
  });
});

describe('closing card contact line', () => {
  it('has no dangling separator when the agent has no email', async () => {
    const card = { displayName: 'Ana', phone: '+5491155551234' };
    const empty = await renderClosingCardPng({ ...card, email: '' });
    const blank = await renderClosingCardPng({ displayName: 'Ana', email: card.phone });
    // Phone alone is drawn exactly like any other single contact value.
    expect(empty.equals(blank)).toBe(true);
  });
});
