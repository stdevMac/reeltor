import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { renderOverlayPng } from '../src/overlay';
import { OVERLAY_SAFE_ZONES } from '../src/overlay-safe-zones';

describe('overlay', () => {
  it('renders a PNG buffer larger than 4KB', async () => {
    const buf = await renderOverlayPng({
      address: 'Av. Corrientes 1234',
      city: 'Buenos Aires',
      price: 'USD 350,000',
      beds: 3,
      baths: 2,
      sqm: 110,
    });
    expect(buf.byteLength).toBeGreaterThan(4000);
    expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  // The text renderer once laid the caption out below the frame, cutting the
  // price off, while the image stayed the right size.
  for (const aspect of ['16:9', '9:16', '1:1'] as const) {
    it(`keeps the ${aspect} caption above the bottom margin`, async () => {
      const buf = await renderOverlayPng(
        { address: 'Av. Corrientes 1234', price: 'USD 350,000', beds: 3, baths: 2, sqm: 110 },
        { aspect },
      );
      const { data, info } = await sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      let last = data.length - 1;
      while (last > 0 && data[last]! < 20) last -= 4;
      const bottom = Math.floor(last / 4 / info.width);
      const zone = OVERLAY_SAFE_ZONES[aspect];
      expect(bottom).toBeGreaterThan(zone.height / 3);
      expect(bottom).toBeLessThan(zone.height - zone.paddingBottom);
    });
  }

  it('renders with optional brand name', async () => {
    const buf = await renderOverlayPng(
      { address: 'Test', price: 'USD 1' },
      { brandName: 'OPSPRINT' },
    );
    expect(buf.byteLength).toBeGreaterThan(4000);
  });

  it('renders a bounded 80-code-point brand and truncates legacy oversize brands', async () => {
    const safe = 'B'.repeat(80);
    const legacy = 'L'.repeat(200);
    const withEmoji = 'A'.repeat(79) + '🎯' + 'TAIL';
    const safeBuf = await renderOverlayPng(
      { address: 'Test', price: 'USD 1' },
      { brandName: safe },
    );
    expect(safeBuf.byteLength).toBeGreaterThan(4000);

    const legacyBuf = await renderOverlayPng(
      { address: 'Test', price: 'USD 1' },
      { brandName: legacy },
    );
    expect(legacyBuf.byteLength).toBeGreaterThan(4000);

    // Emoji at the clip boundary must not break satori (lone surrogates would).
    const emojiBuf = await renderOverlayPng(
      { address: 'Test', price: 'USD 1' },
      { brandName: withEmoji },
    );
    expect(emojiBuf.byteLength).toBeGreaterThan(4000);
  });
});

describe('renderOverlayPng aspect awareness', () => {
  it('renders each aspect at that aspect canvas size', async () => {
    for (const aspect of ['16:9', '9:16', '1:1'] as const) {
      const buf = await renderOverlayPng(
        { address: 'Av. Corrientes 1234', price: 'USD 350.000', beds: 3 },
        { aspect, lang: 'es' },
      );
      const meta = await sharp(buf).metadata();
      expect(meta.width).toBe(OVERLAY_SAFE_ZONES[aspect].width);
      expect(meta.height).toBe(OVERLAY_SAFE_ZONES[aspect].height);
    }
  });

  it('leaves the 9:16 bottom action rail fully transparent', async () => {
    const buf = await renderOverlayPng(
      { address: 'Av. Corrientes 1234', price: 'USD 350.000' },
      { aspect: '9:16', lang: 'es' },
    );
    const zone = OVERLAY_SAFE_ZONES['9:16'];
    // Sample the alpha channel across the bottom chrome band. If any pixel is
    // opaque there, the price/address block is under the Reels action rail.
    const { data, info } = await sharp(buf)
      .extract({
        left: 0,
        top: zone.height - zone.paddingBottom,
        width: zone.width,
        height: zone.paddingBottom,
      })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let maxAlpha = 0;
    for (let i = info.channels - 1; i < data.length; i += info.channels) {
      if (data[i]! > maxAlpha) maxAlpha = data[i]!;
    }
    expect(maxAlpha).toBe(0);
  });
});
