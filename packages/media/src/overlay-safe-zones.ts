import { ASPECT_DIMENSIONS, type ClosingAspect } from './closing-templates';

/**
 * Where overlay text is allowed to live, per aspect.
 *
 * The 9:16 numbers are the platform chrome, not taste: on a 1080x1920 Reels /
 * Stories / TikTok canvas roughly the top 220 px carries the account header and
 * the bottom 450 px carries the caption plus the action rail (like, comment,
 * share, audio). Anything we draw there is covered by the app UI.
 *
 * The centre 1080x1080 square is a second, independent constraint: Instagram
 * renders a 4:5 or 9:16 post as a centre-cropped square in the profile grid, so
 * the PRICE has to sit inside centreSquare(aspect) or the grid thumbnail shows a
 * listing with no price. blockSurvivesSquareCrop() is the assertion for that.
 */
export const REELS_TOP_CHROME_PX = 220;
export const REELS_BOTTOM_CHROME_PX = 450;

export interface OverlaySafeZone {
  width: number;
  height: number;
  paddingTop: number;
  paddingBottom: number;
  paddingX: number;
  /** Widest a text block may be before it risks wrapping into the chrome. */
  maxContentWidth: number;
}

export const OVERLAY_SAFE_ZONES: Record<ClosingAspect, OverlaySafeZone> = {
  '16:9': {
    ...ASPECT_DIMENSIONS['16:9'],
    paddingTop: 80,
    paddingBottom: 80,
    paddingX: 80,
    maxContentWidth: 1200,
  },
  '9:16': {
    ...ASPECT_DIMENSIONS['9:16'],
    paddingTop: REELS_TOP_CHROME_PX,
    paddingBottom: REELS_BOTTOM_CHROME_PX,
    paddingX: 64,
    maxContentWidth: ASPECT_DIMENSIONS['9:16'].width - 64 * 2,
  },
  '1:1': {
    ...ASPECT_DIMENSIONS['1:1'],
    paddingTop: 64,
    paddingBottom: 64,
    paddingX: 64,
    maxContentWidth: ASPECT_DIMENSIONS['1:1'].width - 64 * 2,
  },
};

export interface Block {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The centred square that survives an Instagram grid crop of this aspect. */
export function centreSquare(aspect: ClosingAspect): {
  x: number;
  y: number;
  size: number;
} {
  const { width, height } = ASPECT_DIMENSIONS[aspect];
  const size = Math.min(width, height);
  return {
    x: Math.round((width - size) / 2),
    y: Math.round((height - size) / 2),
    size,
  };
}

export function blockFitsSafeZone(aspect: ClosingAspect, block: Block): boolean {
  const zone = OVERLAY_SAFE_ZONES[aspect];
  return (
    block.x >= zone.paddingX &&
    block.y >= zone.paddingTop &&
    block.x + block.width <= zone.width - zone.paddingX &&
    block.y + block.height <= zone.height - zone.paddingBottom
  );
}

export function blockSurvivesSquareCrop(
  aspect: ClosingAspect,
  block: Block,
): boolean {
  const sq = centreSquare(aspect);
  return (
    block.x >= sq.x &&
    block.y >= sq.y &&
    block.x + block.width <= sq.x + sq.size &&
    block.y + block.height <= sq.y + sq.size
  );
}
