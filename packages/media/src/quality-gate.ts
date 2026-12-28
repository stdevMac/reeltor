import { env } from './env';

export interface ProbeResult {
  durationSeconds: number;
  width: number;
  height: number;
  blackFramePercent: number;
}

export interface QualityResult {
  ok: boolean;
  reason?: string;
}

const TARGET_DURATION = env.VEO_DURATION_SECONDS;
const DURATION_TOLERANCE = 0.3;
const MIN_CLIP_DURATION = 1;
const MIN_WIDTH = 1280;
const MIN_HEIGHT = 720;
const MAX_BLACK_PERCENT = 20;

export function evaluateClip(
  probe: ProbeResult,
  /** null when the engine picks its own length: only reject an empty clip. */
  targetDurationSeconds: number | null = TARGET_DURATION,
): QualityResult {
  if (targetDurationSeconds === null) {
    if (probe.durationSeconds < MIN_CLIP_DURATION) {
      return {
        ok: false,
        reason: `duration ${probe.durationSeconds}s below minimum ${MIN_CLIP_DURATION}s`,
      };
    }
  } else if (Math.abs(probe.durationSeconds - targetDurationSeconds) > DURATION_TOLERANCE) {
    return {
      ok: false,
      reason: `duration ${probe.durationSeconds}s outside ±${DURATION_TOLERANCE}s of ${targetDurationSeconds}s`,
    };
  }
  if (probe.width < MIN_WIDTH || probe.height < MIN_HEIGHT) {
    return {
      ok: false,
      reason: `resolution ${probe.width}x${probe.height} below minimum ${MIN_WIDTH}x${MIN_HEIGHT}`,
    };
  }
  if (probe.blackFramePercent > MAX_BLACK_PERCENT) {
    return {
      ok: false,
      reason: `black frames ${probe.blackFramePercent}% > ${MAX_BLACK_PERCENT}%`,
    };
  }
  return { ok: true };
}

// The assembled MASTER is a different shape than a single clip: it's the full
// multi-clip montage + a closing card, so its duration is open-ended (just
// guard against an empty/near-zero file) and it carries more dark frames from
// the closing card (a looser black-frame bound). Resolution floors are
// aspect-aware: ASPECT_DIMENSIONS puts 9:16 and 1:1 at 1080 on the short edge,
// below the legacy fixed 1280×720 floor that would fail every portrait/square
// derivative (M3-video). Catches a silently-broken ffmpeg assemble before we
// mark the video 'ready' and hand the agent a dead/empty file.
const MASTER_MIN_DURATION = 1;
const MASTER_MAX_BLACK_PERCENT = 50;

/** Aspect of an assembled master / derivative under quality gate. */
export type MasterAspect = '16:9' | '9:16' | '1:1';

// 16:9 keeps the historical 1280×720 (~2/3 of 1920×1080). 9:16 mirrors that
// ratio (720×1280 of 1080×1920). 1:1 floors at the native 1080 design size.
export const MASTER_MIN_RESOLUTION: Record<
  MasterAspect,
  { width: number; height: number }
> = {
  '16:9': { width: 1280, height: 720 },
  '9:16': { width: 720, height: 1280 },
  '1:1': { width: 1080, height: 1080 },
};

export function evaluateMaster(
  probe: ProbeResult,
  aspect: MasterAspect = '16:9',
): QualityResult {
  if (probe.durationSeconds < MASTER_MIN_DURATION) {
    return {
      ok: false,
      reason: `master duration ${probe.durationSeconds}s below minimum ${MASTER_MIN_DURATION}s`,
    };
  }
  const min = MASTER_MIN_RESOLUTION[aspect];
  if (probe.width < min.width || probe.height < min.height) {
    return {
      ok: false,
      reason: `master resolution ${probe.width}x${probe.height} below minimum ${min.width}x${min.height} (${aspect})`,
    };
  }
  if (probe.blackFramePercent > MASTER_MAX_BLACK_PERCENT) {
    return {
      ok: false,
      reason: `master black frames ${probe.blackFramePercent}% > ${MASTER_MAX_BLACK_PERCENT}%`,
    };
  }
  return { ok: true };
}
