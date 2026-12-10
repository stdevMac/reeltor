import { describe, it, expect } from 'vitest';
import {
  OVERLAY_SAFE_ZONES,
  REELS_TOP_CHROME_PX,
  REELS_BOTTOM_CHROME_PX,
  centreSquare,
  blockFitsSafeZone,
  blockSurvivesSquareCrop,
} from '../src/overlay-safe-zones';
import { ASPECT_DIMENSIONS } from '../src/closing-templates';

describe('OVERLAY_SAFE_ZONES', () => {
  it('covers every closing aspect at the matching canvas size', () => {
    for (const aspect of ['16:9', '9:16', '1:1'] as const) {
      const zone = OVERLAY_SAFE_ZONES[aspect];
      expect(zone.width).toBe(ASPECT_DIMENSIONS[aspect].width);
      expect(zone.height).toBe(ASPECT_DIMENSIONS[aspect].height);
    }
  });

  it('keeps 9:16 content clear of the Reels chrome', () => {
    const zone = OVERLAY_SAFE_ZONES['9:16'];
    expect(zone.paddingTop).toBeGreaterThanOrEqual(REELS_TOP_CHROME_PX);
    expect(zone.paddingBottom).toBeGreaterThanOrEqual(REELS_BOTTOM_CHROME_PX);
    expect(REELS_TOP_CHROME_PX).toBe(220);
    expect(REELS_BOTTOM_CHROME_PX).toBe(450);
  });
});

describe('centreSquare', () => {
  it('is the whole frame for 1:1', () => {
    expect(centreSquare('1:1')).toEqual({ x: 0, y: 0, size: 1080 });
  });

  it('is the centred 1080 band for 9:16', () => {
    expect(centreSquare('9:16')).toEqual({ x: 0, y: 420, size: 1080 });
  });

  it('is the centred 1080 band for 16:9', () => {
    expect(centreSquare('16:9')).toEqual({ x: 420, y: 0, size: 1080 });
  });
});

describe('blockFitsSafeZone', () => {
  it('accepts a block inside the padded box', () => {
    expect(
      blockFitsSafeZone('9:16', { x: 64, y: 900, width: 952, height: 500 }),
    ).toBe(true);
  });

  it('rejects a block that runs under the bottom action rail', () => {
    expect(
      blockFitsSafeZone('9:16', { x: 64, y: 1400, width: 952, height: 400 }),
    ).toBe(false);
  });
});

describe('blockSurvivesSquareCrop', () => {
  it('accepts a 9:16 price block that sits in the centre square', () => {
    expect(
      blockSurvivesSquareCrop('9:16', {
        x: 64,
        y: 900,
        width: 952,
        height: 400,
      }),
    ).toBe(true);
  });

  it('rejects a 9:16 block pushed above the centre square', () => {
    expect(
      blockSurvivesSquareCrop('9:16', {
        x: 64,
        y: 240,
        width: 952,
        height: 120,
      }),
    ).toBe(false);
  });
});
