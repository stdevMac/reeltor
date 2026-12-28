import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stat } from 'node:fs/promises';
import { FFMPEG_PATH, probeClip, decorateFfmpegError } from './assemble';
import { DECODE_LIMITS, ENCODE_LIMITS } from './ffmpeg-memory';

const execFileAsync = promisify(execFile);

/**
 * A WhatsApp-DELIVERABLE cut of a finished video.
 *
 * WhatsApp (Cloud API and the app alike) rejects video over 16 MB, and a Status
 * post is capped at 30 seconds. Our master is 1080p CRF 20 at 30 fps with a 4
 * second closing card, which routinely lands well over both. In a WhatsApp-first
 * market the video's whole job is to be SENT on WhatsApp, so this file is not an
 * "extra format", it is the delivery format.
 *
 * NEVER charge for this. The expensive step (Veo) already happened; this is one
 * x264 pass over an existing file.
 */
export const WHATSAPP_MAX_BYTES = 16 * 1024 * 1024;
export const WHATSAPP_MAX_SECONDS = 30;
export const WHATSAPP_TARGET_HEIGHT = 720;
export const WHATSAPP_AUDIO_KBPS = 96;

/** Leave headroom for container overhead and rate-control overshoot. */
const BUDGET_SAFETY = 0.92;
/** Above this the extra bits buy nothing at 720p on a phone. */
const MAX_VIDEO_KBPS = 4500;
/** Below this the property stops being legible, so we prefer to trim instead. */
const MIN_VIDEO_KBPS = 400;

export function whatsappVideoBitrateKbps(
  durationSeconds: number,
  maxBytes: number,
  audioKbps: number,
): number {
  if (durationSeconds <= 0) return MAX_VIDEO_KBPS;
  const totalKbits = (maxBytes * 8 * BUDGET_SAFETY) / 1000;
  const videoKbps = totalKbits / durationSeconds - audioKbps;
  return Math.max(
    MIN_VIDEO_KBPS,
    Math.min(MAX_VIDEO_KBPS, Math.floor(videoKbps)),
  );
}

export interface WhatsAppCutResult {
  path: string;
  bytes: number;
  durationSeconds: number;
}

export interface WhatsAppCutOptions {
  maxSeconds?: number;
  maxBytes?: number;
  /**
   * True when source clips came from a generative AI video model.
   * False for $0 local FFmpeg Ken-Burns slideshows (skips false AI-generated
   * provenance metadata). Defaults to true for backward compatibility.
   */
  generative?: boolean;
}

const WHATSAPP_CUT_TIMEOUT_MS = 180_000;

async function encode(
  inputPath: string,
  outPath: string,
  seconds: number,
  videoKbps: number,
  generative: boolean,
): Promise<void> {
  const args = [
    '-nostdin',
    '-y',
    ...DECODE_LIMITS,
    '-i',
    inputPath,
    '-t',
    String(seconds),
    // -2 keeps the width even, which yuv420p requires.
    '-vf',
    `scale=-2:${WHATSAPP_TARGET_HEIGHT}`,
    // Main profile level 4.0 is what every WhatsApp client decodes in hardware.
    '-c:v',
    'libx264',
    ...ENCODE_LIMITS,
    '-profile:v',
    'main',
    '-level',
    '4.0',
    '-preset',
    'veryfast',
    '-b:v',
    `${videoKbps}k`,
    '-maxrate',
    `${videoKbps}k`,
    '-bufsize',
    `${videoKbps * 2}k`,
    '-pix_fmt',
    'yuv420p',
    '-r',
    '30',
    '-c:a',
    'aac',
    '-b:a',
    `${WHATSAPP_AUDIO_KBPS}k`,
    '-ac',
    '2',
    '-ar',
    '44100',
    '-movflags',
    '+faststart',
    '-map_metadata',
    '0',
    '-metadata',
    generative
      ? 'comment=AI-generated video (Realtor, google/veo)'
      : 'comment=Listing video (Realtor)',
    outPath,
  ];
  try {
    await execFileAsync(FFMPEG_PATH, args, {
      maxBuffer: 64 * 1024 * 1024,
      timeout: WHATSAPP_CUT_TIMEOUT_MS,
    });
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? '';
    throw decorateFfmpegError(
      new Error('whatsapp cut: ffmpeg failed'),
      stderr.split('\n').filter((l) => l.length > 0),
    );
  }
}

export async function renderWhatsAppCut(
  inputPath: string,
  outPath: string,
  options: WhatsAppCutOptions = {},
): Promise<WhatsAppCutResult> {
  const maxSeconds = options.maxSeconds ?? WHATSAPP_MAX_SECONDS;
  const maxBytes = options.maxBytes ?? WHATSAPP_MAX_BYTES;
  const generative = options.generative !== false;
  const source = await probeClip(inputPath);
  const seconds = Math.min(maxSeconds, Math.max(1, source.durationSeconds));

  let kbps = whatsappVideoBitrateKbps(seconds, maxBytes, WHATSAPP_AUDIO_KBPS);
  await encode(inputPath, outPath, seconds, kbps, generative);
  let bytes = (await stat(outPath)).size;

  // One corrective pass. x264 VBV overshoot on a hard-to-encode clip can push a
  // budgeted encode a few percent over; re-encoding at 80% of the budget always
  // lands under it. We do NOT loop: a second miss means something structural is
  // wrong and the caller should see the size rather than spin.
  if (bytes > maxBytes) {
    kbps = Math.max(MIN_VIDEO_KBPS, Math.floor(kbps * 0.8));
    await encode(inputPath, outPath, seconds, kbps, generative);
    bytes = (await stat(outPath)).size;
  }

  const probe = await probeClip(outPath);
  return { path: outPath, bytes, durationSeconds: probe.durationSeconds };
}
