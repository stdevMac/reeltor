import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import jsQR from 'jsqr';
import { buildReferralQrBuffer } from './referral-badge';
import { renderReferralBadge } from './referral-badge';

const baseBadge = {
  code: 'ABC1234',
  referralUrl: 'https://example.com/?ref=ABC1234',
  rewardLine: '+50 mensajes para vos y para quien invitás',
  tagline: 'Sumate a Realtor',
  scanCta: 'Escaneá para registrarte',
};

describe('buildReferralQrBuffer', () => {
  it('encodes the exact referral URL (decodes back)', async () => {
    const url = 'https://example.com/?ref=ABC1234';
    const png = await buildReferralQrBuffer(url);
    const { data, info } = await sharp(png)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const decoded = jsQR(
      new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength),
      info.width,
      info.height,
    );
    expect(decoded?.data).toBe(url);
  });
});

describe('renderReferralBadge', () => {
  it('renders a non-empty opaque 1080x1350 PNG', async () => {
    const png = await renderReferralBadge(baseBadge);
    expect(png.byteLength).toBeGreaterThan(4000);
    // PNG magic bytes
    expect(png.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
    const meta = await sharp(png).metadata();
    expect(meta.format).toBe('png');
    expect(meta.width).toBe(1080);
    expect(meta.height).toBe(1350);
    expect(meta.hasAlpha).toBe(false);
  });
});
