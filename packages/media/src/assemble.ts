import ffmpeg from 'fluent-ffmpeg';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { accessSync, constants as fsConstants, existsSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { snapToBeat } from './music';
import { DECODE_LIMITS, ENCODE_LIMITS, FILTER_LIMITS } from './ffmpeg-memory';
import { buildAudioFilter } from './audio-filter';
import { renderClosingCardPng } from './closing-card';
import {
  type ClosingTemplate,
  type ClosingAspect,
  DEFAULT_CLOSING_TEMPLATE,
  ASPECT_DIMENSIONS,
} from './closing-templates';
import type { AgentCard } from './types';
import type { Lang } from './voiceover-i18n';

// The bundled `@ffmpeg-installer/ffmpeg` binary is a ~2018 static build that
// predates the `xfade` filter (added in ffmpeg 4.3). The clip-to-clip
// crossfade in `buildXfadeChain` therefore fails with "No such filter: xfade
// / Error initializing complex filters". Resolve to a binary that actually has
// xfade: honour an explicit override, then prefer a system ffmpeg (the
// playwright:jammy worker image ships 4.4.2), and only fall back to the stale
// installer if nothing better exists.
function ffmpegHasXfade(bin: string): boolean {
  try {
    const out = execFileSync(bin, ['-hide_banner', '-filters'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return /\bxfade\b/.test(out);
  } catch {
    return false;
  }
}

function pathCandidates(binName: 'ffmpeg' | 'ffprobe'): string[] {
  return (process.env.PATH ?? '')
    .split(delimiter)
    .filter(Boolean)
    .map((dir) => join(dir, binName));
}

function isExecutable(filePath: string): boolean {
  if (!existsSync(filePath)) return false;
  try {
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function executableCandidates(candidates: Array<string | undefined>): string[] {
  return [...new Set(candidates.filter((p): p is string => !!p))]
    .filter(isExecutable);
}

/**
 * Pick the first ffmpeg binary that supports `xfade` (ffmpeg ≥ 4.3).
 *
 * M4-video: previously we console.warn'd and fell back to a pre-4.3 binary,
 * which silently shipped every multi-clip video with hard cuts instead of
 * cinematic crossfades. Match assertVeoGuardrails — refuse to boot rather
 * than degrade quality invisibly. Pure + injectable `hasXfade` so unit tests
 * can exercise the throw without rewriting PATH.
 */
export function selectXfadeCapableFfmpeg(
  candidates: string[],
  hasXfade: (bin: string) => boolean = ffmpegHasXfade,
): string {
  const capable = candidates.find(hasXfade);
  if (capable) return capable;
  throw new Error(
    '[assemble] no ffmpeg with the xfade filter found — multi-clip cinematic crossfades require ffmpeg >= 4.3 on PATH (or FFMPEG_PATH). Refusing to boot with hard-cut-only assembly.',
  );
}

export function resolveFfmpegPath(): string {
  const candidates = executableCandidates([
    process.env.FFMPEG_PATH,
    ...pathCandidates('ffmpeg'),
    '/opt/homebrew/bin/ffmpeg',
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
  ]);
  if (candidates.length === 0) {
    return process.env.FFMPEG_PATH || 'ffmpeg';
  }
  return selectXfadeCapableFfmpeg(candidates);
}

export function resolveFfprobePath(): string {
  const candidates = executableCandidates([
    process.env.FFPROBE_PATH,
    ...pathCandidates('ffprobe'),
    '/opt/homebrew/bin/ffprobe',
    '/usr/bin/ffprobe',
    '/usr/local/bin/ffprobe',
  ]);
  return candidates[0] ?? (process.env.FFPROBE_PATH || 'ffprobe');
}

export const FFMPEG_PATH = resolveFfmpegPath();
export const FFPROBE_PATH = resolveFfprobePath();

const execFileAsync = promisify(execFile);

/** Max stderr lines folded into the rejected error's `message`. ffmpeg's real
 * failure ("Unknown encoder", "No such filter", "Invalid argument") is almost
 * always in the last handful of lines; the full log is kept on `ffmpegStderr`. */
const FFMPEG_STDERR_TAIL = 20;

/**
 * Attach ffmpeg stderr to a rejected error so the failure is debuggable.
 *
 * ffmpeg's stderr holds the actual reason a render failed; dropping it (as the
 * pipeline used to) made the prod assemble failure undebuggable. We append the
 * tail of stderr to `message` (the log / Sentry title) and keep the complete
 * log on a `ffmpegStderr` property — the worker's reportJobFailure() forwards
 * that to Sentry as structured `extra`.
 *
 * Pure: takes the accumulated stderr lines explicitly so it can be unit-tested
 * without spawning ffmpeg.
 */
export function decorateFfmpegError(
  err: Error,
  stderrLines: string[],
): Error & { ffmpegStderr?: string } {
  const decorated = err as Error & { ffmpegStderr?: string };
  if (stderrLines.length === 0) return decorated;
  const full = stderrLines.join('\n');
  const tail = stderrLines.slice(-FFMPEG_STDERR_TAIL).join('\n');
  decorated.ffmpegStderr = full;
  decorated.message = `${err.message}\nffmpeg stderr (tail):\n${tail}`;
  return decorated;
}

const FFMPEG_ASSEMBLE_TIMEOUT_MS = 300_000;
const FFPROBE_TIMEOUT_MS = 30_000;
const BLACKDETECT_TIMEOUT_MS = 60_000;

/** Run ffmpeg via execFile with an explicit arg array. fluent-ffmpeg's
 * command construction corrupts the H264 bitstream for the stage-2
 * concat+ducked-audio graph (valid container metadata but unparseable NAL
 * units / zero keyframes); the explicit-arg CLI invocation is reliable. */
async function runFfmpegArgs(args: string[]): Promise<void> {
  try {
    await execFileAsync(FFMPEG_PATH, ['-nostdin', '-y', ...args], {
      maxBuffer: 64 * 1024 * 1024,
      timeout: FFMPEG_ASSEMBLE_TIMEOUT_MS,
    });
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? '';
    const lines = stderr.split('\n').filter((l) => l.length > 0);
    throw decorateFfmpegError(new Error('ffmpeg failed'), lines);
  }
}

ffmpeg.setFfmpegPath(FFMPEG_PATH);
ffmpeg.setFfprobePath(FFPROBE_PATH);

export interface AssembleInputs {
  clipPaths: string[];
  overlayPng: Buffer;
  voiceoverMp3?: string;
  musicMp3?: string;
  /** Pre-rendered closing-card PNG (used as a fallback / preview). When
   *  `agentCard` is provided, a fresh per-aspect card is rendered instead. */
  closingCardPng?: Buffer;
  /** When set, the closing card is re-rendered per aspect (crop-safe). */
  agentCard?: AgentCard;
  closingCardTemplate?: ClosingTemplate;
  beatTimestamps?: number[];
  /** Voiceover length (s) for the audio duck window. */
  voiceoverDuration?: number;
  /** Voiceover language — used to localize the closing-card CTA. */
  lang?: Lang;
  /**
   * Per-aspect listing overlays. When present the shared 16:9 `overlayPng` is
   * NOT baked into the body master; each aspect composites its own overlay after
   * the crop, so nothing is cropped away. Legacy callers that pass only
   * `overlayPng` keep the old bake-into-body behaviour.
   */
  overlayForAspect?: Partial<Record<ClosingAspect, Buffer>>;
  /** Per-aspect brand layer. Omitted for the unbranded portal target. */
  brandOverlayForAspect?: Partial<Record<ClosingAspect, Buffer>>;
  /** Seconds the brand layer stays visible; undefined = the whole video. */
  brandingSeconds?: number;
  /**
   * Optional per-aspect native clip sets (e.g. native 1440×2560 `9:16` and
   * 1440×1440 `1:1` Ken-Burns clips). When supplied for an aspect, `assemble`
   * crossfades those native-aspect clips instead of cropping/upscaling from
   * the 16:9 body master.
   */
  clipPathsByAspect?: Partial<Record<ClosingAspect, string[]>>;
  /**
   * True when source clips came from a generative AI video model (stamps
   * AI-generated container provenance comment). False for $0 local FFmpeg
   * Ken-Burns slideshows (skips false AI-generated disclosure metadata).
   * Defaults to true for backward compatibility with legacy callers.
   */
  generative?: boolean;
}

export interface AssembleOutputs {
  master16x9Path: string;
  portrait9x16Path: string;
  square1x1Path: string;
  /** 16:9 with NO brand layer, for portal listing media. */
  master16x9UnbrandedPath?: string;
}

export interface ProbeData {
  durationSeconds: number;
  width: number;
  height: number;
}

interface FfprobeJson {
  format?: { duration?: string | number };
  streams?: Array<{
    codec_type?: string;
    width?: number;
    height?: number;
  }>;
}

/**
 * Probe a clip's duration + dimensions via the ffprobe CLI.
 *
 * Uses execFile (not fluent-ffmpeg's `.ffprobe()`) so that when ffprobe fails —
 * e.g. on a malformed Veo clip, the most likely cause of a prod assemble
 * failure that ISN'T a filter/encoder problem — its stderr (the real reason) is
 * captured and folded into the rejected error via decorateFfmpegError, instead
 * of surfacing fluent-ffmpeg's opaque "ffprobe exited with code 1". The worker's
 * reportJobFailure() then forwards `ffmpegStderr` to Sentry.
 */
export async function probeClip(filePath: string): Promise<ProbeData> {
  let stdout: string;
  try {
    ({ stdout } = await execFileAsync(
      FFPROBE_PATH,
      ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type,width,height', '-of', 'json', filePath],
      { maxBuffer: 16 * 1024 * 1024, timeout: FFPROBE_TIMEOUT_MS },
    ));
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? '';
    const lines = stderr.split('\n').filter((l) => l.length > 0);
    throw decorateFfmpegError(new Error(`ffprobe failed for ${filePath}`), lines);
  }
  let data: FfprobeJson;
  try {
    data = JSON.parse(stdout) as FfprobeJson;
  } catch {
    throw new Error(`ffprobe returned unparseable JSON for ${filePath}`);
  }
  const v = data.streams?.find((s) => s.codec_type === 'video');
  if (!v) throw new Error(`no video stream in ${filePath}`);
  return {
    durationSeconds: Number(data.format?.duration ?? 0),
    width: Number(v.width ?? 0),
    height: Number(v.height ?? 0),
  };
}

/**
 * Returns the percentage of the clip's duration that is black, using
 * ffmpeg's blackdetect filter. Pixel threshold pix_th=0.10 and minimum
 * duration d=0.2s are conservative — they catch artifact-y near-black frames
 * but ignore single-frame flickers.
 */
export function blackFramePercent(filePath: string, totalDurationSec: number): Promise<number> {
  return new Promise((resolve, reject) => {
    let totalBlack = 0;
    let settled = false;
    // Keep every stderr line so a failure carries the real ffmpeg reason
    // (decorateFfmpegError) instead of fluent-ffmpeg's bare exit-code error.
    const stderrLines: string[] = [];
    const cmd = ffmpeg(filePath)
      .videoFilter('blackdetect=d=0.2:pix_th=0.10')
      .outputOptions(['-f', 'null'])
      .output('-');

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try {
        cmd.kill('SIGKILL');
      } catch {
        // ignore kill race
      }
      reject(
        decorateFfmpegError(
          new Error(`blackdetect timed out after ${BLACKDETECT_TIMEOUT_MS / 1000}s`),
          stderrLines,
        ),
      );
    }, BLACKDETECT_TIMEOUT_MS);

    cmd
      .on('stderr', (line) => {
        stderrLines.push(line);
        // blackdetect prints lines like:
        // [blackdetect @ 0x…] black_start:0 black_end:0.5 black_duration:0.5
        const m = line.match(/black_duration:([\d.]+)/);
        if (m) totalBlack += Number(m[1]);
      })
      .on('end', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (totalDurationSec <= 0) return resolve(0);
        resolve(Math.min(100, (totalBlack / totalDurationSec) * 100));
      })
      .on('error', (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        reject(decorateFfmpegError(err, stderrLines));
      })
      .run();
  });
}

// ---------------------------------------------------------------------------
// xfade transition between clips.
//
// `concat` bitstream-joins clips into a hard cut. xfade blends adjacent pairs
// over TRANSITION_SECONDS for a cinematic crossfade. For N clips each of
// duration D, after N-1 xfades the resulting video runs N*D - (N-1)*T seconds.
//
// The transition style is fixed here as a sensible default; clients should
// eventually be able to pick from the xfade catalogue (fade, dissolve,
// slideleft, circleopen, …) and set the duration per-video.
// ---------------------------------------------------------------------------

const TRANSITION_SECONDS = 0.5;
const TRANSITION_NAME = 'fade';
const BEAT_SNAP_TOLERANCE = 0.3;

export const CLOSING_CARD_SECONDS = 4;
const CLOSING_FADE_SECONDS = 0.5;

/** Total output length once the closing card is appended to the clip body. */
export function totalWithCard(bodyDuration: number): number {
  return bodyDuration + CLOSING_CARD_SECONDS;
}

/** Builds the xfade filter chain for N clip inputs. Returns the final label
 * (without brackets) that carries the cross-faded video, plus the filter
 * graph segments to concatenate with `;`. For N=1 no xfade is needed — the
 * caller should use `0:v` directly.
 *
 * When `beatTimestamps` are provided, each transition offset is snapped to the
 * nearest earlier beat within `BEAT_SNAP_TOLERANCE` seconds for a music-synced
 * feel. A later beat is never used: by then the outgoing clip has too few frames
 * left to cover the transition. `duration` is the real length of the chain, which
 * a snap shortens, and is what the closing card and audio must be timed to. */
export function buildXfadeChain(
  clipDurations: number[],
  beatTimestamps?: number[],
): { finalLabel: string; segments: string[]; duration: number; offsets: number[] } {
  if (clipDurations.length === 0) {
    throw new Error('buildXfadeChain: no clips');
  }
  if (clipDurations.length === 1) {
    return { finalLabel: '0:v', segments: [], duration: clipDurations[0]!, offsets: [] };
  }
  const segments: string[] = [];
  const offsets: number[] = [];
  let prevLabel = '0:v';
  let cumulative = clipDurations[0]!;
  for (let i = 1; i < clipDurations.length; i++) {
    const out = `vx${i}`;
    // offset is when the transition begins on the previous (cumulative)
    // stream — we want the previous clip to finish exactly TRANSITION_SECONDS
    // before the new clip is fully revealed.
    let offset = Math.max(0, cumulative - TRANSITION_SECONDS);
    if (beatTimestamps && beatTimestamps.length > 0) {
      const latest = offset;
      offset = snapToBeat(
        offset,
        beatTimestamps.filter((b) => b <= latest),
        BEAT_SNAP_TOLERANCE,
      );
    }
    segments.push(
      `[${prevLabel}][${i}:v]xfade=transition=${TRANSITION_NAME}:duration=${TRANSITION_SECONDS}:offset=${offset.toFixed(3)}[${out}]`,
    );
    offsets.push(offset);
    prevLabel = out;
    cumulative = offset + clipDurations[i]!;
  }
  return { finalLabel: prevLabel, segments, duration: cumulative, offsets };
}

const BODY_FPS = 30;

/** One piece of the body: clip `index`, faded in over the end of the clip before. */
export interface BodyPiece {
  index: number;
  /** Where the fade starts in the clip before. Undefined for the first clip. */
  previousFrom?: number;
  frames: number;
}

/**
 * Cut the crossfaded body into one piece per clip, so that ffmpeg opens two clips
 * at a time and not all of them: every open clip costs about 50 MB. The pieces
 * follow the offsets of `buildXfadeChain` and add up to the same frames. Null when
 * a fade would start before the last one ends, which only the chain can draw.
 */
export function bodyPieces(offsets: number[], duration: number): BodyPiece[] | null {
  const starts = [0, ...offsets];
  const at = (seconds: number) => Math.round(seconds * BODY_FPS);
  const pieces: BodyPiece[] = [];
  for (let i = 0; i < starts.length; i++) {
    const start = starts[i]!;
    const end = starts[i + 1] ?? duration;
    if (end - start < TRANSITION_SECONDS) return null;
    pieces.push({
      index: i,
      previousFrom: i === 0 ? undefined : start - starts[i - 1]!,
      frames: at(end) - at(start),
    });
  }
  return pieces;
}

const ASPECTS: ClosingAspect[] = ['16:9', '9:16', '1:1'];

/** Crop/scale/pad filter to fit a body master into a target aspect canvas. */
function bodyFitFilter(aspect: ClosingAspect, nativeAspect = false): string {
  const { width, height } = ASPECT_DIMENSIONS[aspect];
  if (aspect === '16:9' || nativeAspect) {
    return `scale=${width}:${height}:force_original_aspect_ratio=decrease,pad=${width}:${height}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=30,format=yuv420p`;
  }
  const crop = aspect === '9:16' ? 'crop=ih*9/16:ih' : 'crop=ih:ih';
  return `${crop},scale=${width}:${height},setsar=1,fps=30,format=yuv420p`;
}

export interface AspectVideoFilterInput {
  aspect: ClosingAspect;
  /** True when the body input already matches `aspect` natively (no 16:9 center crop). */
  nativeAspect?: boolean;
  /** ffmpeg input index of the per-aspect listing overlay PNG, if any. */
  overlayInputIndex?: number;
  /** ffmpeg input index of the per-aspect closing-card PNG, if any. */
  cardInputIndex?: number;
  /** ffmpeg input index of the per-aspect brand layer PNG, if any. */
  brandInputIndex?: number;
  /** Seconds the brand layer stays visible. undefined = the whole video. */
  brandingSeconds?: number;
}

/**
 * Build the per-aspect video filter chain.
 *
 * ORDER IS THE WHOLE POINT. The listing overlay is composited AFTER the aspect
 * fit, on the target canvas, never before it. Compositing a 1920x1080 overlay on
 * the shared body (what this pipeline did until 2026-07-24) meant the 9:16 crop
 * kept only the centred 607 px of a 1920 px frame and threw the address and the
 * price away with the rest of the left half.
 */
export function buildAspectVideoFilter(
  input: AspectVideoFilterInput,
): { parts: string[]; label: string } {
  const { width, height } = ASPECT_DIMENSIONS[input.aspect];
  const parts: string[] = [
    `[0:v]${bodyFitFilter(input.aspect, input.nativeAspect)}[bodyv]`,
  ];
  let label = 'bodyv';

  if (input.overlayInputIndex != null) {
    parts.push(`[${label}][${input.overlayInputIndex}:v]overlay=0:0[bodyo]`);
    label = 'bodyo';
  }
  if (input.brandInputIndex != null) {
    const enable =
      input.brandingSeconds != null
        ? `:enable='lte(t\\,${input.brandingSeconds})'`
        : '';
    parts.push(
      `[${label}][${input.brandInputIndex}:v]overlay=0:0${enable}[bodyb]`,
    );
    label = 'bodyb';
  }
  if (input.cardInputIndex != null) {
    parts.push(
      `[${input.cardInputIndex}:v]scale=${width}:${height},setsar=1,fps=30,format=yuv420p,fade=t=in:st=0:d=${CLOSING_FADE_SECONDS}[cardv]`,
    );
    parts.push(`[${label}][cardv]concat=n=2:v=1:a=0[catv]`);
    label = 'catv';
  }
  return { parts, label };
}

export async function assemble(inputs: AssembleInputs): Promise<AssembleOutputs> {
  if (inputs.clipPaths.length === 0) throw new Error('assemble: no clips provided');
  const work = await mkdtemp(join(tmpdir(), 'reeltor-asm-'));
  try {
    const overlayPath = join(work, 'overlay.png');
    await writeFile(overlayPath, inputs.overlayPng);

    // ── Stage 1: build the 16:9 BODY master (plus optional native 9:16 / 1:1
    //    body masters when native per-aspect clips are supplied). ───────────────
    const buildBodyMaster = async (
      clips: string[],
      outPath: string,
      bakeLegacyOverlay: boolean,
    ): Promise<number> => {
      const clipDurations = await Promise.all(
        clips.map(async (p) => (await probeClip(p)).durationSeconds),
      );
      const {
        finalLabel: label,
        segments: xfadeSegments,
        duration,
        offsets,
      } = buildXfadeChain(clipDurations, inputs.beatTimestamps);

      const encode = [
        '-an',
        '-c:v',
        'libx264',
        ...ENCODE_LIMITS,
        '-preset',
        'medium',
        '-crf',
        '20',
        '-r',
        String(BODY_FPS),
        '-pix_fmt',
        'yuv420p',
      ];
      // D2 (provenance): carry input container metadata through instead of
      // scrubbing it, and affirmatively label the output as AI-generated when
      // produced by a generative model.
      const comment =
        inputs.generative !== false
          ? 'comment=AI-generated video (Realtor — google/veo)'
          : 'comment=Listing video (Realtor)';

      const pieces = clips.length > 1 ? bodyPieces(offsets, duration) : null;
      if (pieces) {
        const piecePaths: string[] = [];
        for (const { index, previousFrom, frames } of pieces) {
          const piecePath = `${outPath}.${index}.mp4`;
          const args: string[] = [];
          if (previousFrom !== undefined) {
            args.push(
              ...DECODE_LIMITS,
              '-ss',
              previousFrom.toFixed(3),
              '-i',
              clips[index - 1]!,
            );
          }
          args.push(...DECODE_LIMITS, '-i', clips[index]!);
          const clipIdx = previousFrom === undefined ? 0 : 1;
          const parts = [`[${clipIdx}:v]fps=${BODY_FPS}[clip]`];
          let label = 'clip';
          if (previousFrom !== undefined) {
            // The last frame is held in case the clip ends a frame early.
            parts.push(
              `[0:v]fps=${BODY_FPS},tpad=stop_mode=clone:stop_duration=${TRANSITION_SECONDS}[before]`,
              `[before][clip]xfade=transition=${TRANSITION_NAME}:duration=${TRANSITION_SECONDS}:offset=0[faded]`,
            );
            label = 'faded';
          }
          if (bakeLegacyOverlay) {
            args.push('-i', overlayPath);
            parts.push(`[${label}][${clipIdx + 1}:v]overlay=0:0,format=yuv420p[v]`);
          } else {
            parts.push(`[${label}]format=yuv420p[v]`);
          }
          args.push(...FILTER_LIMITS, '-filter_complex', parts.join(';'), '-map', '[v]');
          args.push(...encode, '-frames:v', String(frames), piecePath);
          await runFfmpegArgs(args);
          piecePaths.push(piecePath);
        }
        const listPath = `${outPath}.txt`;
        await writeFile(listPath, piecePaths.map((p) => `file '${basename(p)}'\n`).join(''));
        await runFfmpegArgs([
          '-f',
          'concat',
          '-safe',
          '0',
          '-i',
          listPath,
          '-i',
          clips[0]!,
          '-map',
          '0:v',
          '-c',
          'copy',
          '-map_metadata',
          '1',
          '-metadata',
          comment,
          outPath,
        ]);
        await Promise.all(piecePaths.map((p) => rm(p, { force: true })));
        return duration;
      }

      const overlayIdx = clips.length;
      const parts = [...xfadeSegments];
      if (!bakeLegacyOverlay) {
        // Clean body: every aspect composites its own overlay in stage 2.
        parts.push(`[${label}]format=yuv420p[v]`);
      } else {
        parts.push(`[${label}][${overlayIdx}:v]overlay=0:0,format=yuv420p[v]`);
      }
      const args: string[] = [];
      for (const p of clips) args.push(...DECODE_LIMITS, '-i', p);
      if (bakeLegacyOverlay) args.push('-i', overlayPath);
      args.push(...FILTER_LIMITS, '-filter_complex', parts.join(';'));
      args.push('-map', '[v]', ...encode, '-map_metadata', '0', '-metadata', comment);
      args.push(outPath);
      await runFfmpegArgs(args);
      return duration;
    };

    const hasCard = !!(inputs.agentCard || inputs.closingCardPng);
    const bodyMaster = join(work, 'body_master.mp4');
    const bodyDuration = await buildBodyMaster(
      inputs.clipPaths,
      bodyMaster,
      !inputs.overlayForAspect,
    );
    const total = hasCard ? totalWithCard(bodyDuration) : bodyDuration;

    const nativeBodyByAspect = new Map<ClosingAspect, { path: string; total: number }>();
    if (inputs.clipPathsByAspect) {
      for (const aspect of ['9:16', '1:1'] as const) {
        const nativeClips = inputs.clipPathsByAspect[aspect];
        if (nativeClips && nativeClips.length > 0) {
          const nativePath = join(work, `body_master_${aspect.replace(':', 'x')}.mp4`);
          const nativeDur = await buildBodyMaster(nativeClips, nativePath, false);
          nativeBodyByAspect.set(aspect, {
            path: nativePath,
            total: hasCard ? totalWithCard(nativeDur) : nativeDur,
          });
        }
      }
    }

    // ── Stage 2: per aspect → fit body, append per-aspect closing card,
    //    mux full-length ducked audio. ──────────────────────────────────────────
    const template = inputs.closingCardTemplate ?? DEFAULT_CLOSING_TEMPLATE;
    const outPaths: Record<ClosingAspect, string> = {
      '16:9': join(work, 'master_16x9.mp4'),
      '9:16': join(work, 'portrait_9x16.mp4'),
      '1:1': join(work, 'square_1x1.mp4'),
    };

    // Hoist closing cards by aspect so a second 16:9 (unbranded) pass reuses them.
    const cardByAspect = new Map<ClosingAspect, Buffer>();
    for (const aspect of ASPECTS) {
      const cardPng = inputs.agentCard
        ? await renderClosingCardPng(inputs.agentCard, {
            template,
            aspect,
            lang: inputs.lang,
          })
        : inputs.closingCardPng;
      if (cardPng) cardByAspect.set(aspect, cardPng);
    }

    interface RenderTarget {
      aspect: ClosingAspect;
      branded: boolean;
      outPath: string;
    }
    const hasBrandLayer = !!inputs.brandOverlayForAspect;
    const targets: RenderTarget[] = [
      { aspect: '16:9', branded: hasBrandLayer, outPath: outPaths['16:9'] },
      { aspect: '9:16', branded: hasBrandLayer, outPath: outPaths['9:16'] },
      { aspect: '1:1', branded: hasBrandLayer, outPath: outPaths['1:1'] },
    ];
    // When there is no separate brand layer, the three targets above still
    // render the branded masters (brand is either baked into the listing
    // overlay or absent). Only add the unbranded portal pass when a brand
    // layer exists to omit.
    const unbrandedPath = join(work, 'master_16x9_unbranded.mp4');
    if (hasBrandLayer) {
      // Same body, same overlay, brand layer omitted. The expensive part (Veo)
      // already happened; this is one extra x264 pass.
      targets.push({ aspect: '16:9', branded: false, outPath: unbrandedPath });
    }

    for (const target of targets) {
      const aspect = target.aspect;
      const nativeBody = nativeBodyByAspect.get(aspect);
      const bodyInputPath = nativeBody?.path ?? bodyMaster;
      const targetTotal = nativeBody?.total ?? total;
      const cardPng = cardByAspect.get(aspect);
      const cardPath = join(work, `card_${aspect.replace(':', 'x')}.png`);
      if (cardPng) await writeFile(cardPath, cardPng);

      const args: string[] = [...DECODE_LIMITS, '-i', bodyInputPath];
      let idx = 1;
      let overlayIdx: number | undefined;
      const aspectOverlay = inputs.overlayForAspect?.[aspect];
      if (aspectOverlay) {
        const aspectOverlayPath = join(
          work,
          `overlay_${aspect.replace(':', 'x')}.png`,
        );
        await writeFile(aspectOverlayPath, aspectOverlay);
        args.push('-i', aspectOverlayPath);
        overlayIdx = idx++;
      }
      let brandIdx: number | undefined;
      const brandLayer = target.branded
        ? inputs.brandOverlayForAspect?.[aspect]
        : undefined;
      if (brandLayer) {
        const brandPath = join(work, `brand_${aspect.replace(':', 'x')}.png`);
        await writeFile(brandPath, brandLayer);
        args.push('-i', brandPath);
        brandIdx = idx++;
      }
      let cardIdx: number | undefined;
      if (cardPng) {
        args.push(
          '-loop',
          '1',
          '-framerate',
          '30',
          '-t',
          String(CLOSING_CARD_SECONDS),
          '-i',
          cardPath,
        );
        cardIdx = idx++;
      }
      let voIdx: number | undefined;
      if (inputs.voiceoverMp3) {
        args.push('-i', inputs.voiceoverMp3);
        voIdx = idx++;
      }
      let musicIdx: number | undefined;
      if (inputs.musicMp3) {
        // Loop CC0 background tracks seamlessly so videos longer than 30s
        // never fall silent before the closing card.
        args.push('-stream_loop', '-1', '-i', inputs.musicMp3);
        musicIdx = idx++;
      }

      const built = buildAspectVideoFilter({
        aspect,
        nativeAspect: Boolean(nativeBody),
        overlayInputIndex: overlayIdx,
        cardInputIndex: cardIdx,
        brandInputIndex: brandIdx,
        brandingSeconds: inputs.brandingSeconds,
      });
      const parts: string[] = [...built.parts];
      const videoLabel = built.label;

      const audio = buildAudioFilter({
        totalDuration: targetTotal,
        voIdx,
        musicIdx,
        voiceoverDuration: inputs.voiceoverDuration,
      });
      parts.push(...audio.segments);

      args.push(...FILTER_LIMITS, '-filter_complex', parts.join(';'));
      args.push('-map', `[${videoLabel}]`, '-c:v', 'libx264', ...ENCODE_LIMITS, '-preset', 'medium', '-crf', '20', '-r', '30', '-pix_fmt', 'yuv420p', '-movflags', '+faststart');
      if (audio.hasAudio) {
        args.push('-map', '[a]', '-c:a', 'aac', '-b:a', '160k');
      } else {
        args.push('-an');
      }
      // D2 (provenance): carry input container metadata through instead of
      // scrubbing it, and affirmatively label the output as AI-generated.
      // (SynthID lives in the pixels and survives re-encode regardless; this is
      // the container-level honesty layer.)
      args.push('-map_metadata', '0');
      if (inputs.generative !== false) {
        args.push('-metadata', 'comment=AI-generated video (Realtor — google/veo)');
      } else {
        args.push('-metadata', 'comment=Listing video (Realtor)');
      }
      args.push(target.outPath);
      await runFfmpegArgs(args);
    }

    return {
      master16x9Path: outPaths['16:9'],
      portrait9x16Path: outPaths['9:16'],
      square1x1Path: outPaths['1:1'],
      master16x9UnbrandedPath: hasBrandLayer ? unbrandedPath : undefined,
    };
  } catch (err) {
    await rm(work, { recursive: true, force: true }).catch(() => {});
    throw err;
  }
}
