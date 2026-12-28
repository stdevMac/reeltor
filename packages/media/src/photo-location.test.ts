import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { uprightPhoto, withoutLocation } from './photo-location';

const base = () =>
  sharp({ create: { width: 40, height: 20, channels: 3, background: '#4a6' } }).jpeg();

it('drops GPS data and keeps the photo upright', async () => {
  const located = await base()
    .withExif({ IFD0: { Make: 'Phone' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '34/1 35/1 0/1' } })
    .withMetadata({ orientation: 6 })
    .toBuffer();
  expect((await sharp(located).metadata()).exif).toBeDefined();
  const clean = await withoutLocation(located);
  expect(clean?.contentType).toBe('image/jpeg');
  const meta = await sharp(clean!.bytes).metadata();
  expect(meta.exif).toBeUndefined();
  expect([meta.width, meta.height]).toEqual([20, 40]);
  expect(await withoutLocation(clean!.bytes)).toBeNull();
});

const gps = { IFD0: { Make: 'Phone' }, IFD3: { GPSLatitudeRef: 'S', GPSLatitude: '34/1 35/1 0/1' } };

it('cleans a photo whose last bytes are missing', async () => {
  const located = await base().withExif(gps).toBuffer();
  const clean = await withoutLocation(located.subarray(0, -2));
  expect((await sharp(clean!.bytes).metadata()).exif).toBeUndefined();
});

it('keeps an animation moving', async () => {
  const frames = await Promise.all(
    ['#f00', '#0f0', '#00f'].map((background) =>
      sharp({ create: { width: 20, height: 20, channels: 3, background } }).png().toBuffer(),
    ),
  );
  const located = await sharp(frames, { join: { animated: true } })
    .webp({ delay: [100, 200, 300] })
    .withExif(gps)
    .toBuffer();
  const meta = await sharp((await withoutLocation(located))!.bytes).metadata();
  expect(meta).toMatchObject({ pages: 3, delay: [100, 200, 300] });
  expect(meta.exif).toBeUndefined();
});

it('leaves a photo without a location untouched', async () => {
  expect(await withoutLocation(await base().toBuffer())).toBeNull();
  const camera = await base().withExif({ IFD0: { Make: 'Phone' } }).toBuffer();
  expect(await withoutLocation(camera)).toBeNull();
});

describe('uprightPhoto', () => {
  it('turns a sideways photo and leaves the others alone', async () => {
    const make = (orientation?: number) => {
      const image = sharp({ create: { width: 40, height: 20, channels: 3, background: 'red' } });
      return (orientation ? image.withMetadata({ orientation }) : image).jpeg().toBuffer();
    };
    const turned = await sharp(await uprightPhoto(await make(6))).metadata();
    expect([turned.width, turned.height, turned.orientation ?? 1]).toEqual([20, 40, 1]);
    const plain = await make();
    expect(await uprightPhoto(plain)).toBe(plain);
  });
});
