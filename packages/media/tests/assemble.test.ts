import { describe, it, expect, beforeAll } from 'vitest';
import { accessSync, constants as fsConstants } from 'node:fs';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  blackFramePercent,
  probeClip,
  assemble,
  decorateFfmpegError,
  FFMPEG_PATH,
  FFPROBE_PATH,
  CLOSING_CARD_SECONDS,
  totalWithCard,
  buildAspectVideoFilter,
  bodyPieces,
  buildXfadeChain,
  selectXfadeCapableFfmpeg,
} from '../src/assemble';

/** Returns true if the file's video stream decodes with no errors AND has at
 * least one keyframe. Catches the "valid container, corrupt H264 bitstream"
 * failure mode that probeClip cannot see. */
function decodesCleanly(path: string): boolean {
  try {
    execFileSync(FFMPEG_PATH, ['-nostdin', '-v', 'error', '-i', path, '-f', 'null', '-'], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    return true;
  } catch {
    return false;
  }
}
import { ENCODE_LIMITS } from '../src/ffmpeg-memory';
import { renderOverlayPng } from '../src/overlay';
import { renderBrandOverlayPng } from '../src/brand-overlay';
import { renderClosingCardPng } from '../src/closing-card';

describe('resolveFfmpegPath', () => {
  it('resolves to an ffmpeg binary that supports the xfade filter', () => {
    // xfade (added in ffmpeg 4.3) drives the clip-to-clip crossfade. The
    // bundled @ffmpeg-installer binary is too old and lacks it, which made
    // every multi-clip assemble fail in production with "Error initializing
    // complex filters / Invalid argument".
    const filters = execFileSync(FFMPEG_PATH, ['-hide_banner', '-filters'], {
      encoding: 'utf8',
    });
    expect(filters).toMatch(/\bxfade\b/);
  });
});

describe('selectXfadeCapableFfmpeg (M4-video boot guard)', () => {
  // A base-image bump that only ships the pre-4.3 bundled binary used to
  // console.warn and silently ship every multi-clip video with hard cuts.
  // Match assertVeoGuardrails: refuse to boot without a cinematic-capable ffmpeg.
  it('returns the first candidate that reports xfade support', () => {
    const path = selectXfadeCapableFfmpeg(
      ['/old/ffmpeg', '/good/ffmpeg', '/also/ffmpeg'],
      (bin) => bin === '/good/ffmpeg',
    );
    expect(path).toBe('/good/ffmpeg');
  });

  it('throws when no candidate has the xfade filter', () => {
    expect(() =>
      selectXfadeCapableFfmpeg(
        ['/old/ffmpeg', '/also-old/ffmpeg'],
        () => false,
      ),
    ).toThrow(/xfade/i);
  });

  it('throws when the candidate list is empty', () => {
    expect(() => selectXfadeCapableFfmpeg([], () => true)).toThrow(/xfade/i);
  });
});

describe('resolveFfprobePath', () => {
  it('resolves to an executable ffprobe binary', () => {
    expect(() => accessSync(FFPROBE_PATH, fsConstants.X_OK)).not.toThrow();
  });
});

async function makeColorClip(
  filePath: string,
  color: string,
  durationSec: number,
): Promise<void> {
  execFileSync(
    FFMPEG_PATH,
    [
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      `color=c=${color}:s=1920x1080:d=${durationSec}:r=30`,
      '-t',
      String(durationSec),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      filePath,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
}

function makeSilentMp3(filePath: string): void {
  execFileSync(
    FFMPEG_PATH,
    [
      '-nostdin',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=channel_layout=stereo:sample_rate=44100',
      '-t',
      '30',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      filePath,
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] },
  );
}

let work: string;
let blackClip: string;
let blueClip: string;

beforeAll(async () => {
  work = await mkdtemp(join(tmpdir(), 'reeltor-asm-test-'));
  blackClip = join(work, 'black.mp4');
  blueClip = join(work, 'blue.mp4');
  await makeColorClip(blackClip, 'black', 5);
  await makeColorClip(blueClip, 'blue', 5);
}, 60_000);

describe('probeClip', () => {
  it('reports the duration and dimensions of a 5s 1080p clip', async () => {
    const p = await probeClip(blueClip);
    expect(p.width).toBe(1920);
    expect(p.height).toBe(1080);
    expect(p.durationSeconds).toBeGreaterThan(4.8);
    expect(p.durationSeconds).toBeLessThan(5.2);
  });

  it('rejects with a decorated, stderr-carrying error on an unreadable clip', async () => {
    // A malformed/empty clip is the most likely assemble failure that ISN'T a
    // filter/encoder problem. probeClip must surface ffprobe's real stderr (via
    // decorateFfmpegError) so reportJobFailure can forward it to Sentry —
    // otherwise the failure is undebuggable, exactly the prod symptom.
    const bogus = join(work, 'not-a-video.mp4');
    await writeFile(bogus, 'this is not an mp4');
    let caught: (Error & { ffmpegStderr?: string }) | undefined;
    try {
      await probeClip(bogus);
    } catch (e) {
      caught = e as Error & { ffmpegStderr?: string };
    }
    expect(caught).toBeDefined();
    expect(caught!.message).toContain('ffprobe failed');
    // The decorated error carries the full ffprobe stderr for Sentry.
    expect(typeof caught!.ffmpegStderr).toBe('string');
    expect(caught!.ffmpegStderr!.length).toBeGreaterThan(0);
  });
});

describe('blackFramePercent', () => {
  it('returns ~100 for an all-black clip', async () => {
    const pct = await blackFramePercent(blackClip, 5);
    expect(pct).toBeGreaterThan(80);
  });

  it('returns ~0 for a non-black clip', async () => {
    const pct = await blackFramePercent(blueClip, 5);
    expect(pct).toBeLessThan(5);
  });
});

describe('assemble', () => {
  it('produces 16:9 + 9:16 outputs from two synthetic clips with overlay', async () => {
    const overlayPng = await renderOverlayPng({
      address: 'Test Property',
      price: 'USD 100,000',
      beds: 2,
      baths: 1,
    });

    const out = await assemble({
      clipPaths: [blueClip, blueClip],
      overlayPng,
    });

    const master = await probeClip(out.master16x9Path);
    const portrait = await probeClip(out.portrait9x16Path);

    // Total duration ≈ 10s (two 5s clips). Allow ±1s drift from concat.
    expect(master.durationSeconds).toBeGreaterThan(9);
    expect(master.durationSeconds).toBeLessThan(11);
    expect(master.width).toBe(1920);
    expect(master.height).toBe(1080);

    expect(portrait.width).toBe(1080);
    expect(portrait.height).toBe(1920);
  }, 90_000);
});

describe('assemble with music', () => {
  it('produces master output when musicPath is provided', async () => {
    const overlayPng = await renderOverlayPng({
      address: 'Test',
      price: 'USD 100,000',
    });

    // Create a silent audio track as test music
    const musicPath = join(work, 'music.mp3');
    makeSilentMp3(musicPath);

    const out = await assemble({
      clipPaths: [blueClip, blueClip],
      overlayPng,
      musicMp3: musicPath,
    });

    const master = await probeClip(out.master16x9Path);
    expect(master.durationSeconds).toBeGreaterThan(8);
    expect(master.width).toBe(1920);
  }, 120_000);
});

describe('assemble with closing card', () => {
  it('composites closing card as fade-over on last clip', async () => {
    const overlayPng = await renderOverlayPng({
      address: 'Test',
      price: 'USD 100,000',
    });
    const closingPng = await renderClosingCardPng({
      displayName: 'Agent',
      email: 'a@b.com',
    });

    const out = await assemble({
      clipPaths: [blueClip, blueClip],
      overlayPng,
      closingCardPng: closingPng,
    });

    const master = await probeClip(out.master16x9Path);
    expect(master.durationSeconds).toBeGreaterThan(8);
    expect(master.width).toBe(1920);
  }, 120_000);
});

describe('totalWithCard', () => {
  it('adds the closing-card seconds to the body duration', () => {
    expect(totalWithCard(24)).toBe(24 + CLOSING_CARD_SECONDS);
  });
});

describe('assemble — per-aspect outputs with appended closing card', () => {
  it('produces 16:9, 9:16 and 1:1 files whose duration includes the card', async () => {
    const overlay = await renderOverlayPng({ address: '1 Test St', price: 'USD 100' }, {});
    const closingCardPng = await renderClosingCardPng(
      { displayName: 'Agent', email: 'a@b.com' },
      { aspect: '16:9' },
    );
    // synthetic 30s music to exercise the concat-video + ducked-audio path
    const musicPath = join(work, 'music_integ.mp3');
    makeSilentMp3(musicPath);

    const out = await assemble({
      clipPaths: [blackClip, blueClip],
      overlayPng: overlay,
      closingCardPng,
      closingCardTemplate: 'minimal-dark',
      musicMp3: musicPath,
    });

    const m = await probeClip(out.master16x9Path);
    const p = await probeClip(out.portrait9x16Path);
    const s = await probeClip(out.square1x1Path);
    for (const probe of [m, p, s]) {
      expect(probe.durationSeconds).toBeGreaterThan(12.5);
      expect(probe.durationSeconds).toBeLessThan(14.5);
    }
    expect(m.width).toBe(1920);
    expect(m.height).toBe(1080);
    expect(p.width).toBe(1080);
    expect(p.height).toBe(1920);
    expect(s.width).toBe(1080);
    expect(s.height).toBe(1080);
    // Regression guard: every aspect must DECODE cleanly (not just have valid
    // container metadata). The fluent-ffmpeg construction bug produced files
    // that probed fine but had corrupt H264 / zero keyframes.
    expect(decodesCleanly(out.master16x9Path)).toBe(true);
    expect(decodesCleanly(out.portrait9x16Path)).toBe(true);
    expect(decodesCleanly(out.square1x1Path)).toBe(true);
  }, 120_000);
});

describe('assemble — provenance metadata (D2c)', () => {
  // TDD Step 1: assert that the rendered output carries container-level
  // AI-provenance metadata. Before the implementation the comment tag is absent
  // and ffprobe returns an empty tags object → test fails.
  it('embeds AI-provenance comment tag in every rendered aspect output', async () => {
    const overlayPng = await renderOverlayPng({ address: 'Provenance Test', price: 'USD 1' });
    const out = await assemble({
      clipPaths: [blueClip],
      overlayPng,
    });

    const EXPECTED_COMMENT = 'AI-generated video (Realtor — google/veo)';

    for (const outputPath of [out.master16x9Path, out.portrait9x16Path, out.square1x1Path]) {
      const raw = execFileSync(
        FFPROBE_PATH,
        ['-v', 'quiet', '-show_format', '-of', 'json', outputPath],
        { encoding: 'utf8' },
      );
      const probe = JSON.parse(raw) as { format?: { tags?: Record<string, string> } };
      const comment = probe.format?.tags?.comment ?? probe.format?.tags?.COMMENT ?? '';
      // Assert the arg-level flags that produce this tag:
      // args must have contained '-map_metadata' and '-metadata comment=...'
      // We verify the observable effect: the tag is present in the container.
      expect(comment).toBe(EXPECTED_COMMENT);
    }
  }, 90_000);
});

describe('decorateFfmpegError', () => {
  // The pipeline used to reject with fluent-ffmpeg's bare "ffmpeg exited with
  // code 1" Error and discard stderr entirely — which is exactly why the prod
  // assemble failure was undebuggable. This surfaces the actual ffmpeg stderr
  // (where the real "Unknown encoder / no such filter" lines live) on both the
  // message (for the log/Sentry title) and a property (for full context).
  it('appends the tail of ffmpeg stderr to the error message', () => {
    const err = new Error('ffmpeg exited with code 1');
    const lines = Array.from({ length: 40 }, (_, i) => `L${i}`);

    const out = decorateFfmpegError(err, lines);

    expect(out.message).toContain('ffmpeg exited with code 1');
    expect(out.message).toContain('L39'); // last line — the real failure
  });

  it('keeps only the tail in the message but the full stderr on the property', () => {
    const err = new Error('ffmpeg failed');
    const lines = Array.from({ length: 40 }, (_, i) => `L${i}`);

    const out = decorateFfmpegError(err, lines) as Error & {
      ffmpegStderr?: string;
    };

    expect(out.message).not.toContain('L0'); // head trimmed from the title
    expect(out.ffmpegStderr).toContain('L0'); // full stderr retained
    expect(out.ffmpegStderr).toContain('L39');
  });

  it('returns the error untouched when there is no stderr', () => {
    const err = new Error('boom');

    const out = decorateFfmpegError(err, []) as Error & {
      ffmpegStderr?: string;
    };

    expect(out.message).toBe('boom');
    expect(out.ffmpegStderr).toBeUndefined();
  });
});

describe('buildAspectVideoFilter', () => {
  it('composites the per-aspect overlay AFTER the aspect fit', () => {
    const built = buildAspectVideoFilter({
      aspect: '9:16',
      overlayInputIndex: 3,
      cardInputIndex: undefined,
      brandInputIndex: undefined,
      brandingSeconds: undefined,
    });
    const fit = built.parts.findIndex((p) => p.includes('crop=ih*9/16:ih'));
    const ov = built.parts.findIndex((p) => p.includes('[3:v]overlay=0:0'));
    expect(fit).toBeGreaterThanOrEqual(0);
    expect(ov).toBeGreaterThan(fit);
    expect(built.label).not.toBe('bodyv');
  });

  it('omits the overlay stage entirely when no overlay input is given', () => {
    const built = buildAspectVideoFilter({
      aspect: '16:9',
      overlayInputIndex: undefined,
      cardInputIndex: undefined,
      brandInputIndex: undefined,
      brandingSeconds: undefined,
    });
    expect(built.parts.some((p) => p.includes('overlay=0:0'))).toBe(false);
    expect(built.label).toBe('bodyv');
  });

  it('skips 16:9 center-crop when nativeAspect is true for 9:16 and 1:1', () => {
    const portrait = buildAspectVideoFilter({
      aspect: '9:16',
      nativeAspect: true,
      overlayInputIndex: 1,
    });
    expect(portrait.parts[0]).not.toContain('crop=ih*9/16:ih');
    expect(portrait.parts[0]).toContain('scale=1080:1920');

    const square = buildAspectVideoFilter({
      aspect: '1:1',
      nativeAspect: true,
      overlayInputIndex: 1,
    });
    expect(square.parts[0]).not.toContain('crop=ih:ih');
    expect(square.parts[0]).toContain('scale=1080:1080');
  });
});

describe('buildAspectVideoFilter branding', () => {
  it('time-caps the brand layer when brandingSeconds is set', () => {
    const built = buildAspectVideoFilter({
      aspect: '16:9',
      overlayInputIndex: 1,
      cardInputIndex: undefined,
      brandInputIndex: 2,
      brandingSeconds: 15,
    });
    expect(built.parts.join(';')).toContain(
      "[2:v]overlay=0:0:enable='lte(t\\,15)'",
    );
  });

  it('leaves the brand layer on for the whole video when uncapped', () => {
    const built = buildAspectVideoFilter({
      aspect: '16:9',
      overlayInputIndex: 1,
      cardInputIndex: undefined,
      brandInputIndex: 2,
      brandingSeconds: undefined,
    });
    expect(built.parts.join(';')).toContain('[2:v]overlay=0:0[bodyb]');
    expect(built.parts.join(';')).not.toContain('enable=');
  });
});

describe('assemble unbranded target', () => {
  it('emits an unbranded 16:9 file alongside the branded one', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'reeltor-unbranded-'));
    const clip = join(dir, 'a.mp4');
    await makeColorClip(clip, 'red', 2);
    const overlay = await renderOverlayPng(
      { address: 'Portal Test', price: 'USD 1' },
      { aspect: '16:9' },
    );
    const brand = await renderBrandOverlayPng({
      aspect: '16:9',
      brandName: 'ACME',
    });
    const out = await assemble({
      clipPaths: [clip],
      overlayPng: overlay,
      overlayForAspect: { '16:9': overlay },
      brandOverlayForAspect: { '16:9': brand! },
      brandingSeconds: 15,
    });
    expect(out.master16x9UnbrandedPath).toBeTruthy();
    expect(decodesCleanly(out.master16x9UnbrandedPath!)).toBe(true);
    expect(out.master16x9UnbrandedPath).not.toBe(out.master16x9Path);
  }, 60_000);
});

describe('buildXfadeChain beat snapping', () => {
  // 75 BPM: a beat every 0.8s, so the ideal 4.5s cut has beats at 4.0 and 4.8.
  const beats = Array.from({ length: 30 }, (_, i) => i * 0.8);
  const offsets = (segments: string[]) =>
    segments.map((s) => Number(/offset=([\d.]+)/.exec(s)![1]));

  it('never starts a transition too late for the outgoing clip to cover it', () => {
    const chain = buildXfadeChain([5, 5], beats);
    expect(offsets(chain.segments)).toEqual([4.5]);
    expect(chain.duration).toBeCloseTo(9.5);
  });

  it('carries a snap forward and reports the real duration', () => {
    const chain = buildXfadeChain([5, 5, 5], [4.3, 8.7]);
    // Snapped 0.2s early, so the second clip ends at 9.3 and its cut is due at 8.8.
    expect(offsets(chain.segments)).toEqual([4.3, 8.7]);
    expect(chain.duration).toBeCloseTo(13.7);
  });

  it('keeps the plain arithmetic without music', () => {
    const chain = buildXfadeChain([5, 5, 5]);
    expect(offsets(chain.segments)).toEqual([4.5, 9]);
    expect(chain.duration).toBeCloseTo(14);
  });
});

describe('joining clips two at a time', () => {
  it('cuts one piece per clip that add up to the whole body', () => {
    const { offsets, duration } = buildXfadeChain([5, 5, 5], [4.3, 8.7]);
    const pieces = bodyPieces(offsets, duration)!;
    expect(pieces.map((p) => p.frames)).toEqual([129, 132, 150]);
    expect(pieces[1]!.previousFrom).toBeCloseTo(4.3);
    expect(pieces[2]!.previousFrom).toBeCloseTo(4.4);
    expect(bodyPieces([0.2, 0.4], 0.9)).toBeNull();
  });

  it('keeps every frame of every clip in its place', async () => {
    // Every frame is a step brighter than the last, so its brightness tells which it is.
    // The steps are wide: ffmpeg rounds differently on each kind of processor.
    const clip = join(work, 'steps.mp4');
    execFileSync(
      FFMPEG_PATH,
      [
        '-nostdin', '-y', '-f', 'lavfi',
        '-i', "color=black:s=1920x1080:r=30:d=1.5,format=gray,geq=lum='30+4*N',format=yuv420p",
        '-c:v', 'libx264', '-crf', '12', '-pix_fmt', 'yuv420p', clip,
      ],
      { stdio: 'ignore' },
    );
    const PIXELS = 32 * 32;
    const brightness = (path: string) => {
      const raw = execFileSync(FFMPEG_PATH, [
        '-nostdin', '-v', 'error', '-i', path,
        '-vf', 'crop=32:32,format=gray', '-f', 'rawvideo', '-',
      ]);
      return Array.from({ length: raw.length / PIXELS }, (_, i) =>
        raw.subarray(i * PIXELS, (i + 1) * PIXELS).reduce((sum, v) => sum + v, 0) / PIXELS,
      );
    };
    const beats = [0.8];
    const { master16x9Path } = await assemble({
      clipPaths: [clip, clip, clip],
      overlayPng: Buffer.alloc(0),
      overlayForAspect: {},
      beatTimestamps: beats,
      generative: false,
    } as unknown as Parameters<typeof assemble>[0]);

    const source = brightness(clip);
    const joined = brightness(master16x9Path);
    const { offsets, duration } = buildXfadeChain([1.5, 1.5, 1.5], beats);
    expect(joined).toHaveLength(Math.round(duration * 30));
    const closest = (value: number) =>
      source.reduce((best, v, i) => (Math.abs(v - value) < Math.abs(source[best]! - value) ? i : best), 0);
    const starts = [0, ...offsets].map((offset) => Math.round(offset * 30));
    const misplaced = starts.flatMap((start, i) => {
      const wrong: number[] = [];
      // The first 15 frames of a later clip are the fade.
      for (let at = start + (i === 0 ? 0 : 15); at < (starts[i + 1] ?? joined.length); at++) {
        if (closest(joined[at]!) !== at - start) wrong.push(at);
      }
      return wrong;
    });
    expect(misplaced).toEqual([]);
    expect(decodesCleanly(master16x9Path)).toBe(true);
  }, 120_000);

  it('bounds the frames ffmpeg holds in memory whatever the host', () => {
    expect(Number(ENCODE_LIMITS[1])).toBeLessThanOrEqual(4);
    expect(ENCODE_LIMITS).toContain('rc-lookahead=10');
  });
});
