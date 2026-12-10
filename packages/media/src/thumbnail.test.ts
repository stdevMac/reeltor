import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { isThumbnailWidth, renderThumbnail } from './thumbnail';

async function jpeg(width: number, height: number): Promise<Buffer> {
  return sharp({
    create: { width, height, channels: 3, background: { r: 200, g: 180, b: 140 } },
  })
    .jpeg({ quality: 90 })
    .toBuffer();
}

describe('renderThumbnail', () => {
  it('downscales to the requested width as webp', async () => {
    const out = await renderThumbnail(await jpeg(2400, 1600), 480);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.width).toBe(480);
    expect(meta.height).toBe(320);
  });

  it('never enlarges a small source', async () => {
    const out = await renderThumbnail(await jpeg(300, 200), 960);
    const meta = await sharp(out).metadata();
    expect(meta.width).toBe(300);
  });

  it('is much smaller than the source', async () => {
    const src = await jpeg(3000, 2000);
    const out = await renderThumbnail(src, 480);
    expect(out.byteLength).toBeLessThan(src.byteLength / 4);
  });
});

describe('isThumbnailWidth', () => {
  it('accepts only the allowlisted widths', () => {
    expect(isThumbnailWidth(160)).toBe(true);
    expect(isThumbnailWidth(480)).toBe(true);
    expect(isThumbnailWidth(960)).toBe(true);
    expect(isThumbnailWidth(1600)).toBe(true);
    expect(isThumbnailWidth(481)).toBe(false);
    expect(isThumbnailWidth('480')).toBe(false);
  });
});
