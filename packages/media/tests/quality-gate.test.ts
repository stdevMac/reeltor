import { describe, it, expect } from 'vitest';
import { evaluateClip, evaluateMaster, type ProbeResult } from '../src/quality-gate';
import { env } from '../src/env';

// This passing clip is deliberately at every production floor/boundary:
// configured target duration, 1280x720, and the 20% black-frame limit.
const clipAtProductionThresholds: ProbeResult = {
  durationSeconds: env.VEO_DURATION_SECONDS,
  width: 1280,
  height: 720,
  blackFramePercent: 20,
};

describe('quality-gate', () => {
  it('passes a clip at the configured duration, 720p floor, and 20% black-frame threshold', () => {
    expect(evaluateClip(clipAtProductionThresholds).ok).toBe(true);
  });

  it('accepts any real length when the engine picks its own, but not an empty clip', () => {
    const clip = (durationSeconds: number) =>
      evaluateClip({ ...clipAtProductionThresholds, durationSeconds }, null).ok;
    expect(clip(5)).toBe(true);
    expect(clip(10)).toBe(true);
    expect(clip(0)).toBe(false);
  });

  it('fails when duration is too short', () => {
    expect(
      evaluateClip({
        ...clipAtProductionThresholds,
        durationSeconds: env.VEO_DURATION_SECONDS - 0.5,
      }).ok,
    ).toBe(false);
  });

  it('fails when duration is too long', () => {
    expect(
      evaluateClip({
        ...clipAtProductionThresholds,
        durationSeconds: env.VEO_DURATION_SECONDS + 0.6,
      }).ok,
    ).toBe(false);
  });

  it('passes when duration is within tolerance', () => {
    expect(
      evaluateClip({
        ...clipAtProductionThresholds,
        durationSeconds: env.VEO_DURATION_SECONDS - 0.2,
      }).ok,
    ).toBe(true);
    expect(
      evaluateClip({
        ...clipAtProductionThresholds,
        durationSeconds: env.VEO_DURATION_SECONDS + 0.2,
      }).ok,
    ).toBe(true);
  });

  it('fails above the 20% black-frame threshold', () => {
    expect(evaluateClip({ ...clipAtProductionThresholds, blackFramePercent: 20.1 }).ok).toBe(false);
  });

  it('fails when resolution is too small', () => {
    expect(evaluateClip({ ...clipAtProductionThresholds, width: 1279, height: 720 }).ok).toBe(false);
  });

  it('returns a reason on failure', () => {
    const r = evaluateClip({
      ...clipAtProductionThresholds,
      durationSeconds: 2,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/duration/i);
  });
});

describe('evaluateMaster', () => {
  // A real master is a multi-clip assembly + closing card. This passing fixture
  // sits at the 1280x720 floor and 50% black-frame threshold; duration is above
  // the one-second minimum because masters have no target duration.
  const masterAtProductionThresholds: ProbeResult = {
    durationSeconds: 30,
    width: 1280,
    height: 720,
    blackFramePercent: 50,
  };

  it('passes a master at the 720p and 50% black-frame thresholds', () => {
    expect(evaluateMaster(masterAtProductionThresholds).ok).toBe(true);
  });

  it('fails an empty/near-zero-duration master', () => {
    const r = evaluateMaster({
      ...masterAtProductionThresholds,
      durationSeconds: 0.4,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/duration/i);
  });

  it('fails below 1280x720', () => {
    const r = evaluateMaster({
      ...masterAtProductionThresholds,
      width: 1279,
      height: 720,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/resolution/i);
  });

  it('fails above the 50% master black-frame threshold', () => {
    const r = evaluateMaster({
      ...masterAtProductionThresholds,
      blackFramePercent: 50.1,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/black/i);
  });

  // M3-video: ASPECT_DIMENSIONS puts 9:16 and 1:1 at 1080 on the short edge,
  // below the legacy fixed 1280×720 floor. evaluateMaster must accept those
  // native sizes when given the matching aspect, or every portrait/square
  // derivative would always fail the gate.
  it('passes a native 9:16 master at 1080×1920 when aspect is 9:16', () => {
    const r = evaluateMaster(
      {
        durationSeconds: 30,
        width: 1080,
        height: 1920,
        blackFramePercent: 10,
      },
      '9:16',
    );
    expect(r.ok).toBe(true);
  });

  it('passes a native 1:1 master at 1080×1080 when aspect is 1:1', () => {
    const r = evaluateMaster(
      {
        durationSeconds: 30,
        width: 1080,
        height: 1080,
        blackFramePercent: 10,
      },
      '1:1',
    );
    expect(r.ok).toBe(true);
  });

  it('still fails a 9:16 master below the aspect-aware floor', () => {
    const r = evaluateMaster(
      {
        durationSeconds: 30,
        width: 719,
        height: 1280,
        blackFramePercent: 10,
      },
      '9:16',
    );
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/resolution/i);
  });

  it('defaults to the 16:9 1280×720 floor when aspect is omitted', () => {
    const r = evaluateMaster({
      durationSeconds: 30,
      width: 1080,
      height: 1080,
      blackFramePercent: 10,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toMatch(/resolution/i);
  });
});
