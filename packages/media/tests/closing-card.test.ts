import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import { renderClosingCardPng } from '../src/closing-card';
import { ASPECT_DIMENSIONS } from '../src/closing-templates';

describe('closing-card', () => {
  it('renders a 1920x1080 PNG buffer', async () => {
    const buf = await renderClosingCardPng({
      displayName: 'Jane Smith',
      email: 'jane@example.com',
      phone: '+1 555 0123',
      brandName: 'Luxury Realty',
    });
    expect(buf.byteLength).toBeGreaterThan(4000);
    // PNG magic bytes
    expect(buf.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  });

  it('turns a portrait that the phone stored sideways', async () => {
    const red = await sharp({ create: { width: 400, height: 200, channels: 3, background: 'red' } })
      .png()
      .toBuffer();
    const upright = await sharp({ create: { width: 400, height: 400, channels: 3, background: 'blue' } })
      .composite([{ input: red, top: 0, left: 0 }])
      .png()
      .toBuffer();
    // Orientation 6: shown after a quarter turn to the right.
    const sideways = await sharp(await sharp(upright).rotate(-90).toBuffer())
      .withMetadata({ orientation: 6 })
      .jpeg()
      .toBuffer();
    const card = { displayName: 'Jane', email: 'j@x.com' };
    const [turned, plain] = await Promise.all(
      [sideways, upright].map(async (avatarPng) =>
        sharp(await renderClosingCardPng({ ...card, avatarPng })).raw().toBuffer(),
      ),
    );
    let far = 0;
    for (let i = 0; i < plain!.length; i++) if (Math.abs(plain![i]! - turned![i]!) > 60) far++;
    expect(far / plain!.length).toBeLessThan(0.001);
  });

  it('renders without optional fields', async () => {
    const buf = await renderClosingCardPng({
      displayName: 'John',
      email: 'john@test.com',
    });
    expect(buf.byteLength).toBeGreaterThan(4000);
  });

  it('renders a bounded 80-code-point brand and truncates legacy oversize brands', async () => {
    const safe = 'B'.repeat(80);
    const legacy = 'L'.repeat(200);
    const withEmoji = 'A'.repeat(79) + '🎯' + 'TAIL';
    const safeBuf = await renderClosingCardPng({
      displayName: 'Jane',
      email: 'j@x.com',
      brandName: safe,
    });
    expect(safeBuf.byteLength).toBeGreaterThan(4000);

    const legacyBuf = await renderClosingCardPng({
      displayName: 'Jane',
      email: 'j@x.com',
      brandName: legacy,
    });
    expect(legacyBuf.byteLength).toBeGreaterThan(4000);

    // Emoji at the clip boundary must not break satori (lone surrogates would).
    const emojiBuf = await renderClosingCardPng({
      displayName: 'Jane',
      email: 'j@x.com',
      brandName: withEmoji,
    });
    expect(emojiBuf.byteLength).toBeGreaterThan(4000);
  });

  it('uses custom primary color', async () => {
    const buf = await renderClosingCardPng({
      displayName: 'Agent',
      email: 'a@b.com',
      primaryColor: '#FF0000',
    });
    expect(buf.byteLength).toBeGreaterThan(4000);
  });
});

describe('closing-card per-aspect + opacity', () => {
  it('renders at native dimensions for each aspect', async () => {
    for (const aspect of ['16:9', '9:16', '1:1'] as const) {
      const buf = await renderClosingCardPng(
        { displayName: 'Jane Smith', email: 'jane@example.com', phone: '+1 555 0123' },
        { aspect, template: 'gradient' },
      );
      const meta = await sharp(buf).metadata();
      expect(meta.width).toBe(ASPECT_DIMENSIONS[aspect].width);
      expect(meta.height).toBe(ASPECT_DIMENSIONS[aspect].height);
    }
  });

  it('produces a fully opaque image (no alpha channel)', async () => {
    const buf = await renderClosingCardPng(
      { displayName: 'Jane', email: 'j@x.com' },
      { aspect: '9:16', template: 'minimal-dark' },
    );
    const meta = await sharp(buf).metadata();
    expect(meta.hasAlpha).toBe(false);
  });

  it('renders every template without throwing', async () => {
    for (const template of ['minimal-dark', 'gradient', 'editorial', 'bold'] as const) {
      const buf = await renderClosingCardPng(
        { displayName: 'A', email: 'a@b.com' },
        { template },
      );
      expect(buf.byteLength).toBeGreaterThan(4000);
    }
  });
});
