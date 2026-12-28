import sharp from 'sharp';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { FFMPEG_PATH, decorateFfmpegError } from './assemble';
import { ENCODE_LIMITS } from './ffmpeg-memory';
import { ASPECT_DIMENSIONS, type ClosingAspect } from './closing-templates';
import type { Vibe } from './types';

const execFileAsync = promisify(execFile);
const KEN_BURNS_FFMPEG_TIMEOUT_MS = 120_000;

/**
 * Bound libvips/Sharp cache and thread concurrency for low-RAM containers
 * (e.g. 2 GB VPS). Call once at worker/web boot.
 */
export function configureSharpRuntime(
  opts: { cache?: boolean; concurrency?: number } = {},
): void {
  sharp.cache(opts.cache ?? false);
  sharp.concurrency(opts.concurrency ?? 2);
}

export const KEN_BURNS_MOTIONS = [
  'zoom_in',
  'zoom_out',
  'pan_left',
  'pan_right',
  'diagonal_drift',
] as const;

export type KenBurnsMotion = (typeof KEN_BURNS_MOTIONS)[number];

export const KEN_BURNS_FPS = 30;
export const DEFAULT_KEN_BURNS_DURATION_SECONDS = 5;

/**
 * Oversampled working canvas dimensions per aspect ratio. Rendering zoompan
 * from a 1.33x oversampled frame keeps pans/zooms sharp and smooth at 30 fps.
 */
export const OVERSAMPLED_DIMENSIONS: Record<
  ClosingAspect,
  { width: number; height: number }
> = {
  '16:9': { width: 2560, height: 1440 },
  '9:16': { width: 1440, height: 2560 },
  '1:1': { width: 1440, height: 1440 },
};

export function pickMotionForIndex(index: number): KenBurnsMotion {
  return KEN_BURNS_MOTIONS[Math.abs(index) % KEN_BURNS_MOTIONS.length]!;
}

/**
 * Prepare a listing photo for Ken-Burns animation:
 *   1. EXIF auto-orient (`.rotate()`)
 *   2. Attention-aware smart crop to oversampled target dimensions
 *   3. Subtle vibe-specific color grading
 */
export async function prepareKenBurnsFrame(
  photoBuffer: Buffer,
  opts: { aspect?: ClosingAspect; vibe?: Vibe } = {},
): Promise<Buffer> {
  const aspect = opts.aspect ?? '16:9';
  const vibe = opts.vibe ?? 'cinematic';
  const { width, height } = OVERSAMPLED_DIMENSIONS[aspect];

  let pipeline = sharp(photoBuffer)
    .rotate()
    .resize(width, height, {
      fit: 'cover',
      position: sharp.strategy.attention,
      withoutEnlargement: false,
    });

  if (vibe === 'cinematic') {
    pipeline = pipeline
      .modulate({ brightness: 1.01, saturation: 1.06 })
      .linear(1.04, -4);
  } else if (vibe === 'warm') {
    pipeline = pipeline
      .modulate({ brightness: 1.03, saturation: 1.1 })
      .recomb([
        [1.03, 0.01, 0],
        [0, 1.0, 0],
        [0, 0, 0.96],
      ]);
  } else {
    // 'modern': crisp editorial clarity
    pipeline = pipeline
      .modulate({ brightness: 1.02, saturation: 1.03 })
      .sharpen({ sigma: 0.8 });
  }

  return pipeline.jpeg({ quality: 92 }).toBuffer();
}

/**
 * Build the FFmpeg `zoompan` filter expression for a choreographed camera
 * motion. Uses frame index `on` (0 .. totalFrames-1) so every motion starts
 * and ends cleanly at exact zoom/pan bounds with zero jitter.
 */
export function buildZoompanFilter(opts: {
  motion: KenBurnsMotion;
  durationSeconds: number;
  aspect?: ClosingAspect;
  fps?: number;
}): string {
  const aspect = opts.aspect ?? '16:9';
  const fps = opts.fps ?? KEN_BURNS_FPS;
  const totalFrames = Math.max(1, Math.round(opts.durationSeconds * fps));
  const denom = Math.max(1, totalFrames - 1);
  const { width, height } = ASPECT_DIMENSIONS[aspect];

  // Progress p in [0, 1] across the clip duration.
  const p = `(on/${denom})`;
  let zExpr: string;
  let xExpr: string;
  let yExpr: string;

  switch (opts.motion) {
    case 'zoom_in':
      zExpr = `1.0+0.12*${p}`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'zoom_out':
      zExpr = `1.12-0.12*${p}`;
      xExpr = 'iw/2-(iw/zoom/2)';
      yExpr = 'ih/2-(ih/zoom/2)';
      break;
    case 'pan_left':
      zExpr = '1.12';
      xExpr = `(iw-iw/zoom)*(1-${p})`;
      yExpr = '(ih-ih/zoom)/2';
      break;
    case 'pan_right':
      zExpr = '1.12';
      xExpr = `(iw-iw/zoom)*${p}`;
      yExpr = '(ih-ih/zoom)/2';
      break;
    case 'diagonal_drift':
      zExpr = `1.04+0.08*${p}`;
      xExpr = `(iw-iw/zoom)*${p}`;
      yExpr = `(ih-ih/zoom)*${p}`;
      break;
  }

  // The source frame is a JPEG (full-range YUV). Without the explicit range
  // conversion ffmpeg keeps it and encodes yuvj420p, which players that assume
  // limited range show with crushed shadows and clipped highlights.
  return `zoompan=z='${zExpr}':x='${xExpr}':y='${yExpr}':d=${totalFrames}:s=${width}x${height}:fps=${fps},scale=in_range=full:out_range=tv,setsar=1,format=yuv420p`;
}

export interface RenderKenBurnsClipOptions {
  photoBuffer: Buffer;
  vibe?: Vibe;
  motion?: KenBurnsMotion;
  clipIndex?: number;
  /** Clip duration in seconds (default 5; recommended 4–6). */
  durationSeconds?: number;
  aspect?: ClosingAspect;
  /** Optional explicit output path; defaults to a temp `.mp4` file. */
  outPath?: string;
}

export interface KenBurnsClipResult {
  localPath: string;
  motion: KenBurnsMotion;
  durationSeconds: number;
  aspect: ClosingAspect;
}

/**
 * Render one $0.00 local FFmpeg Ken-Burns MP4 clip from a listing photo buffer.
 * Ready to feed straight into `assemble.ts` (`xfade`, BPM beat snapping, Satori
 * overlays, closing card, 16:9 / 9:16 / 1:1, WhatsApp cut).
 */
export async function renderKenBurnsClip(
  opts: RenderKenBurnsClipOptions,
): Promise<KenBurnsClipResult> {
  const aspect = opts.aspect ?? '16:9';
  const durationSeconds =
    opts.durationSeconds ?? DEFAULT_KEN_BURNS_DURATION_SECONDS;
  const motion = opts.motion ?? pickMotionForIndex(opts.clipIndex ?? 0);
  const totalFrames = Math.max(1, Math.round(durationSeconds * KEN_BURNS_FPS));

  const workDir = await mkdtemp(join(tmpdir(), 'reeltor-kb-'));
  const framePath = join(workDir, 'frame.jpg');
  const outPath =
    opts.outPath ??
    join(
      tmpdir(),
      `kb-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`,
    );

  try {
    const prepared = await prepareKenBurnsFrame(opts.photoBuffer, {
      aspect,
      vibe: opts.vibe,
    });
    await writeFile(framePath, prepared);

    const vf = buildZoompanFilter({
      motion,
      durationSeconds,
      aspect,
      fps: KEN_BURNS_FPS,
    });

    const args = [
      '-nostdin',
      '-y',
      '-i',
      framePath,
      '-vf',
      vf,
      '-frames:v',
      String(totalFrames),
      '-c:v',
      'libx264',
      ...ENCODE_LIMITS,
      '-preset',
      'fast',
      '-crf',
      '19',
      '-r',
      String(KEN_BURNS_FPS),
      '-pix_fmt',
      'yuv420p',
      '-an',
      outPath,
    ];

    try {
      await execFileAsync(FFMPEG_PATH, args, {
        maxBuffer: 32 * 1024 * 1024,
        timeout: KEN_BURNS_FFMPEG_TIMEOUT_MS,
      });
    } catch (err) {
      await unlink(outPath).catch(() => {});
      const stderr = (err as { stderr?: string }).stderr ?? '';
      const lines = stderr.split('\n').filter((l) => l.length > 0);
      throw decorateFfmpegError(new Error('ken-burns ffmpeg failed'), lines);
    }

    return {
      localPath: outPath,
      motion,
      durationSeconds,
      aspect,
    };
  } catch (err) {
    await unlink(outPath).catch(() => {});
    throw err;
  } finally {
    await rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
