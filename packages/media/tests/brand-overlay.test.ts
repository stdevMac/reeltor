import { describe, it, expect } from 'vitest';
import sharp from 'sharp';
import {
  renderBrandOverlayPng,
  PORTAL_BRANDING_SECONDS,
} from '../src/brand-overlay';
import { OVERLAY_SAFE_ZONES } from '../src/overlay-safe-zones';

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('renderBrandOverlayPng', () => {
  it('caps portal branding at 15 seconds', () => {
    expect(PORTAL_BRANDING_SECONDS).toBe(15);
  });

  it('returns null when there is nothing to brand', async () => {
    await expect(renderBrandOverlayPng({ aspect: '16:9' })).resolves.toBeNull();
  });

  it('renders a transparent layer at the aspect canvas size', async () => {
    const buf = await renderBrandOverlayPng({
      aspect: '9:16',
      brandName: 'GRUPO NORTE',
    });
    expect(buf).not.toBeNull();
    const meta = await sharp(buf!).metadata();
    expect(meta.width).toBe(OVERLAY_SAFE_ZONES['9:16'].width);
    expect(meta.height).toBe(OVERLAY_SAFE_ZONES['9:16'].height);
    expect(meta.hasAlpha).toBe(true);
  });

  it('renders with a logo buffer and no brand name', async () => {
    const buf = await renderBrandOverlayPng({
      aspect: '1:1',
      brandLogoPng: TINY_PNG,
    });
    expect(buf).not.toBeNull();
  });

  it('survives an unreadable logo by degrading to the wordmark', async () => {
    const buf = await renderBrandOverlayPng({
      aspect: '16:9',
      brandName: 'ACME',
      brandLogoPng: Buffer.from('not a png'),
    });
    expect(buf).not.toBeNull();
  });
});
