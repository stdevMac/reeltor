import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { getObjectBuffer, publicAssetUrl } from '@reeltor/storage-notify/r2';
import type { ClosingAspect } from './closing-templates';
import { env } from './env';
import {
  DEFAULT_KEN_BURNS_DURATION_SECONDS,
  pickMotionForIndex,
  renderKenBurnsClip,
} from './ken-burns';
import type { Vibe } from './types';
import { buildPrompt, generateClip as generateOpenRouterVeoClip } from './veo';

async function safeGetMediaSettings<const K extends readonly string[]>(
  keys: K,
): Promise<Partial<Record<K[number], string | undefined>>> {
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings === 'function') {
      return await mod.getSettings(keys);
    }
  } catch {
    // DB-free unit tests fall back to process.env.
  }
  return {};
}

function firstNonEmpty(...values: Array<string | undefined>): string {
  for (const v of values) {
    const t = v?.trim();
    if (t) return t;
  }
  return '';
}

/**
 * A submit that timed out may already have been accepted and billed, so it must
 * not be retried. A refused connection was not, and stays retryable.
 */
async function submitOnce(send: () => Promise<Response>): Promise<Response> {
  try {
    return await send();
  } catch (err) {
    const name = (err as { name?: unknown } | null)?.name;
    if (name === 'TimeoutError' || name === 'AbortError') {
      throw Object.assign(new Error('video submit timeout: request aborted'), {
        retryable: false as const,
        cause: err,
      });
    }
    throw err;
  }
}

/**
 * Run everything that follows an accepted submit. The clip is billed by then,
 * and a retryable error would make the job submit (and bill) a new one.
 */
async function afterAcceptedSubmit<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
      retryable: false as const,
    });
  }
}

/** One status GET. Null means a transient failure: wait and poll again. */
async function pollOnce(
  label: string,
  send: () => Promise<Response>,
): Promise<Response | null> {
  let res: Response;
  try {
    res = await send();
  } catch {
    return null;
  }
  if (res.status >= 500 || res.status === 429) return null;
  if (!res.ok) throw new Error(`${label} ${res.status}: ${await res.text()}`);
  return res;
}

export type VideoEngineName = 'slideshow' | 'openrouter' | 'fal' | 'google_veo';

export interface VideoEngineClipInput {
  photoKey?: string;
  photoBuffer?: Buffer;
  imageUrl?: string;
  vibe: Vibe;
  clipIndex: number;
  durationSeconds?: number;
  aspect?: ClosingAspect;
  promptExtra?: string;
}

export interface VideoEngineClipResult {
  localPath: string;
  /** Actual clip duration in seconds, used by the clip quality gate. */
  durationSeconds?: number;
  /** True only for generative AI video engines (controls AI disclosure tagging). */
  generative: boolean;
  provider: VideoEngineName;
  model: string;
}

export interface VideoEngine {
  readonly name: VideoEngineName;
  readonly generative: boolean;
  readonly model: string;
  generateClip(input: VideoEngineClipInput): Promise<VideoEngineClipResult>;
}

/**
 * Default $0.00 local FFmpeg Ken-Burns engine.
 * Reads photo bytes directly via `getObjectBuffer` — zero API keys, zero public URLs.
 */
export class SlideshowVideoEngine implements VideoEngine {
  readonly name: VideoEngineName = 'slideshow';
  readonly generative = false;
  readonly model = 'ffmpeg-ken-burns';
  private readonly defaultDurationSeconds: number;
  private readonly getBuffer: (key: string) => Promise<Buffer>;

  constructor(opts: {
    durationSeconds?: number;
    getObjectBufferImpl?: (key: string) => Promise<Buffer>;
  } = {}) {
    this.defaultDurationSeconds =
      opts.durationSeconds ??
      (Number(process.env.KEN_BURNS_CLIP_SECONDS) ||
        DEFAULT_KEN_BURNS_DURATION_SECONDS);
    this.getBuffer = opts.getObjectBufferImpl ?? getObjectBuffer;
  }

  async generateClip(
    input: VideoEngineClipInput,
  ): Promise<VideoEngineClipResult> {
    const photoBuffer =
      input.photoBuffer ??
      (input.photoKey ? await this.getBuffer(input.photoKey) : undefined);
    if (!photoBuffer) {
      throw new Error(
        'slideshow video engine requires photoBuffer or photoKey',
      );
    }
    const rendered = await renderKenBurnsClip({
      photoBuffer,
      vibe: input.vibe,
      motion: pickMotionForIndex(input.clipIndex),
      clipIndex: input.clipIndex,
      durationSeconds: input.durationSeconds ?? this.defaultDurationSeconds,
      aspect: input.aspect ?? '16:9',
    });
    return {
      localPath: rendered.localPath,
      durationSeconds: rendered.durationSeconds,
      generative: false,
      provider: 'slideshow',
      model: this.model,
    };
  }
}

/**
 * OpenRouter async video adapter (Veo 3.1 Lite/Fast, Wan, Kling).
 */
export class OpenRouterVideoEngine implements VideoEngine {
  readonly name: VideoEngineName = 'openrouter';
  readonly generative = true;
  readonly model: string;

  constructor(model?: string) {
    this.model = model ?? process.env.OPENROUTER_VIDEO_MODEL ?? env.OPENROUTER_VIDEO_MODEL;
  }

  async generateClip(
    input: VideoEngineClipInput,
  ): Promise<VideoEngineClipResult> {
    const { localPath } = await generateOpenRouterVeoClip({
      prompt: buildPrompt(input.vibe, input.promptExtra),
      imageR2Key: input.photoKey,
      imageUrl: input.imageUrl,
    });
    return {
      localPath,
      generative: true,
      provider: 'openrouter',
      model: this.model,
    };
  }
}

export interface FalVideoEngineOptions {
  apiKey?: string;
  model?: string;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxPollMs?: number;
  getObjectBufferImpl?: (key: string) => Promise<Buffer>;
}

/**
 * fal.ai queue/poll image-to-video adapter (Wan / Kling, ~$0.05-$0.25/clip).
 */
export class FalVideoEngine implements VideoEngine {
  readonly name: VideoEngineName = 'fal';
  readonly generative = true;
  readonly model: string;
  private readonly explicitApiKey: string | undefined;
  private readonly apiKey: string;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly maxPollMs: number;
  private readonly getBuffer: (key: string) => Promise<Buffer>;

  constructor(opts: FalVideoEngineOptions = {}) {
    this.explicitApiKey = opts.apiKey;
    this.apiKey = firstNonEmpty(
      opts.apiKey,
      process.env.FAL_API_KEY,
      process.env.FAL_KEY,
      env.FAL_API_KEY,
      env.FAL_KEY,
    );
    this.model =
      firstNonEmpty(opts.model, process.env.FAL_VIDEO_MODEL, env.FAL_VIDEO_MODEL) ||
      env.FAL_VIDEO_MODEL;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.pollIntervalMs = opts.pollIntervalMs ?? 5_000;
    this.maxPollMs = opts.maxPollMs ?? 8 * 60 * 1000;
    this.getBuffer = opts.getObjectBufferImpl ?? getObjectBuffer;
  }

  private async resolveApiKey(): Promise<string> {
    if (this.explicitApiKey !== undefined) return this.explicitApiKey.trim();
    const live = await safeGetMediaSettings(['FAL_API_KEY']);
    return firstNonEmpty(
      live.FAL_API_KEY,
      process.env.FAL_API_KEY,
      process.env.FAL_KEY,
      this.apiKey,
    );
  }

  private async resolveImageInput(input: VideoEngineClipInput): Promise<string> {
    if (input.imageUrl) return input.imageUrl;
    if (input.photoBuffer) {
      return `data:image/jpeg;base64,${input.photoBuffer.toString('base64')}`;
    }
    if (input.photoKey) {
      const publicUrl = publicAssetUrl(input.photoKey);
      if (publicUrl) return publicUrl;
      const buf = await this.getBuffer(input.photoKey);
      return `data:image/jpeg;base64,${buf.toString('base64')}`;
    }
    throw new Error('fal video engine requires imageUrl, photoBuffer, or photoKey');
  }

  async generateClip(
    input: VideoEngineClipInput,
  ): Promise<VideoEngineClipResult> {
    const apiKey = await this.resolveApiKey();
    if (!apiKey) {
      throw new Error('fal video engine: FAL_API_KEY / FAL_KEY is not configured');
    }
    const imageUrl = await this.resolveImageInput(input);
    const submitUrl = `https://queue.fal.run/${this.model}`;
    const submitRes = await submitOnce(() =>
      this.fetchImpl(submitUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Key ${apiKey}`,
        },
        body: JSON.stringify({
          prompt: buildPrompt(input.vibe, input.promptExtra),
          image_url: imageUrl,
          aspect_ratio: input.aspect ?? '16:9',
        }),
        signal: AbortSignal.timeout(30_000),
      }),
    );
    if (!submitRes.ok) {
      throw new Error(
        `fal submit ${submitRes.status}: ${(await submitRes.text()).slice(0, 300)}`,
      );
    }
    return afterAcceptedSubmit(async () => {
      const submitJson = (await submitRes.json()) as {
        request_id?: string;
        status_url?: string;
        response_url?: string;
      };
      const statusUrl =
        submitJson.status_url ??
        (submitJson.request_id
          ? `${submitUrl}/requests/${submitJson.request_id}/status`
          : undefined);
      const responseUrl =
        submitJson.response_url ??
        (submitJson.request_id
          ? `${submitUrl}/requests/${submitJson.request_id}`
          : undefined);
      if (!statusUrl || !responseUrl) {
        throw Object.assign(
          new Error('fal submit: missing status_url/request_id'),
          { retryable: false as const },
        );
      }

      const deadline = Date.now() + this.maxPollMs;
      while (Date.now() < deadline) {
        await sleep(this.pollIntervalMs);
        const pollRes = await pollOnce('fal poll', () =>
          this.fetchImpl(statusUrl, {
            headers: { authorization: `Key ${apiKey}` },
            signal: AbortSignal.timeout(30_000),
          }),
        );
        if (!pollRes) continue;
        const statusJson = (await pollRes.json()) as {
          status?: string;
          error?: string;
        };
        if (statusJson.status === 'FAILED' || statusJson.error) {
          throw Object.assign(
            new Error(`fal generation failed: ${statusJson.error ?? 'unknown'}`),
            { retryable: false as const },
          );
        }
        if (statusJson.status === 'COMPLETED') {
          const resultRes = await this.fetchImpl(responseUrl, {
            headers: { authorization: `Key ${apiKey}` },
            signal: AbortSignal.timeout(30_000),
          });
          if (!resultRes.ok) {
            throw new Error(
              `fal result ${resultRes.status}: ${await resultRes.text()}`,
            );
          }
          const resultJson = (await resultRes.json()) as {
            video?: { url?: string };
          };
          const videoUrl = resultJson.video?.url;
          if (!videoUrl) {
            throw new Error('fal result: missing video.url');
          }
          const dlRes = await this.fetchImpl(videoUrl, {
            signal: AbortSignal.timeout(180_000),
          });
          if (!dlRes.ok) {
            throw new Error(`fal video download ${dlRes.status}`);
          }
          const buf = Buffer.from(await dlRes.arrayBuffer());
          const localPath = join(
            tmpdir(),
            `fal-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`,
          );
          await writeFile(localPath, buf);
          return {
            localPath,
            generative: true,
            provider: 'fal',
            model: this.model,
          };
        }
      }
      throw Object.assign(
        new Error(`fal video generation timed out after ${this.maxPollMs / 1000}s`),
        { retryable: false as const },
      );
    });
  }
}

export interface GoogleVeoVideoEngineOptions {
  apiKey?: string;
  model?: string;
  durationSeconds?: number;
  fetchImpl?: typeof fetch;
  pollIntervalMs?: number;
  maxPollMs?: number;
  getObjectBufferImpl?: (key: string) => Promise<Buffer>;
}

/**
 * Direct Gemini / Veo REST adapter (`predictLongRunning` + operation polling).
 * Uses `VEO_API_KEY` or `GEMINI_API_KEY`.
 */
export class GoogleVeoVideoEngine implements VideoEngine {
  readonly name: VideoEngineName = 'google_veo';
  readonly generative = true;
  readonly model: string;
  private readonly explicitApiKey: string | undefined;
  private readonly apiKey: string;
  private readonly durationSeconds: number;
  private readonly fetchImpl: typeof fetch;
  private readonly pollIntervalMs: number;
  private readonly maxPollMs: number;
  private readonly getBuffer: (key: string) => Promise<Buffer>;

  constructor(opts: GoogleVeoVideoEngineOptions = {}) {
    this.explicitApiKey = opts.apiKey;
    this.apiKey = firstNonEmpty(
      opts.apiKey,
      process.env.GOOGLE_AI_API_KEY,
      process.env.VEO_API_KEY,
      process.env.GEMINI_API_KEY,
      env.GOOGLE_AI_API_KEY,
      env.VEO_API_KEY,
      env.GEMINI_API_KEY,
    );
    this.model = firstNonEmpty(opts.model, process.env.VEO_MODEL, env.VEO_MODEL) || env.VEO_MODEL;
    this.durationSeconds = opts.durationSeconds ?? env.VEO_DURATION_SECONDS;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.pollIntervalMs = opts.pollIntervalMs ?? 8_000;
    this.maxPollMs = opts.maxPollMs ?? 8 * 60 * 1000;
    this.getBuffer = opts.getObjectBufferImpl ?? getObjectBuffer;
  }

  private async resolveApiKey(): Promise<string> {
    if (this.explicitApiKey !== undefined) return this.explicitApiKey.trim();
    const live = await safeGetMediaSettings(['GOOGLE_AI_API_KEY']);
    return firstNonEmpty(
      live.GOOGLE_AI_API_KEY,
      process.env.GOOGLE_AI_API_KEY,
      process.env.VEO_API_KEY,
      process.env.GEMINI_API_KEY,
      this.apiKey,
    );
  }

  async generateClip(
    input: VideoEngineClipInput,
  ): Promise<VideoEngineClipResult> {
    const apiKey = await this.resolveApiKey();
    if (!apiKey) {
      throw new Error(
        'google_veo video engine: GOOGLE_AI_API_KEY / VEO_API_KEY / GEMINI_API_KEY is not configured',
      );
    }
    let photoBuffer = input.photoBuffer;
    if (!photoBuffer && input.photoKey) {
      photoBuffer = await this.getBuffer(input.photoKey);
    }
    if (!photoBuffer) {
      throw new Error(
        'google_veo video engine requires photoBuffer or photoKey',
      );
    }

    const base = 'https://generativelanguage.googleapis.com/v1beta';
    const submitRes = await submitOnce(() =>
      this.fetchImpl(
        `${base}/models/${this.model}:predictLongRunning`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            instances: [
              {
                prompt: buildPrompt(input.vibe, input.promptExtra),
                image: {
                  bytesBase64Encoded: photoBuffer.toString('base64'),
                  mimeType: 'image/jpeg',
                },
              },
            ],
            parameters: {
              aspectRatio: input.aspect ?? '16:9',
              durationSeconds: input.durationSeconds ?? this.durationSeconds,
            },
          }),
          signal: AbortSignal.timeout(30_000),
        },
      ),
    );
    if (!submitRes.ok) {
      throw new Error(
        `google_veo submit ${submitRes.status}: ${(await submitRes.text()).slice(0, 300)}`,
      );
    }
    return afterAcceptedSubmit(async () => {
      const submitJson = (await submitRes.json()) as { name?: string };
      if (!submitJson.name) {
        throw Object.assign(new Error('google_veo submit: missing operation name'), {
          retryable: false as const,
        });
      }

      const deadline = Date.now() + this.maxPollMs;
      while (Date.now() < deadline) {
        await sleep(this.pollIntervalMs);
        const pollRes = await pollOnce('google_veo poll', () =>
          this.fetchImpl(`${base}/${submitJson.name}`, {
            headers: { 'x-goog-api-key': apiKey },
            signal: AbortSignal.timeout(30_000),
          }),
        );
        if (!pollRes) continue;
        const op = (await pollRes.json()) as {
          done?: boolean;
          error?: { message?: string };
          response?: {
            generateVideoResponse?: {
              generatedSamples?: Array<{ video?: { uri?: string } }>;
            };
          };
        };
        if (op.error) {
          throw Object.assign(
            new Error(`google_veo failed: ${op.error.message ?? 'unknown'}`),
            { retryable: false as const },
          );
        }
        if (op.done) {
          const uri =
            op.response?.generateVideoResponse?.generatedSamples?.[0]?.video?.uri;
          if (!uri) {
            throw new Error('google_veo: done but missing generated video URI');
          }
          const dlRes = await this.fetchImpl(uri, {
            headers: { 'x-goog-api-key': apiKey },
            signal: AbortSignal.timeout(180_000),
          });
          if (!dlRes.ok) {
            throw new Error(`google_veo download ${dlRes.status}`);
          }
          const buf = Buffer.from(await dlRes.arrayBuffer());
          const localPath = join(
            tmpdir(),
            `gveo-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`,
          );
          await writeFile(localPath, buf);
          return {
            localPath,
            generative: true,
            provider: 'google_veo',
            model: this.model,
          };
        }
      }
      throw Object.assign(
        new Error(`google_veo timed out after ${this.maxPollMs / 1000}s`),
        { retryable: false as const },
      );
    });
  }
}

export function resolveVideoEngineName(
  override?: string,
  sourceEnv: Record<string, string | undefined> = process.env,
): VideoEngineName {
  const raw = (override ?? sourceEnv.VIDEO_ENGINE ?? 'slideshow')
    .trim()
    .toLowerCase();
  if (
    raw === 'slideshow' ||
    raw === 'openrouter' ||
    raw === 'fal' ||
    raw === 'google_veo'
  ) {
    return raw;
  }
  return 'slideshow';
}

export function resolveVideoEngine(override?: VideoEngineName): VideoEngine {
  const name = resolveVideoEngineName(override);
  switch (name) {
    case 'openrouter':
      return new OpenRouterVideoEngine();
    case 'fal':
      return new FalVideoEngine();
    case 'google_veo':
      return new GoogleVeoVideoEngine();
    case 'slideshow':
    default:
      return new SlideshowVideoEngine();
  }
}

export async function resolveVideoEngineNameAsync(
  override?: string,
): Promise<VideoEngineName> {
  if (override) return resolveVideoEngineName(override);
  const live = await safeGetMediaSettings(['VIDEO_ENGINE']);
  return resolveVideoEngineName(undefined, {
    ...process.env,
    ...(live.VIDEO_ENGINE ? { VIDEO_ENGINE: live.VIDEO_ENGINE } : {}),
  });
}

export async function resolveVideoEngineAsync(
  override?: VideoEngineName,
): Promise<VideoEngine> {
  const name = await resolveVideoEngineNameAsync(override);
  return resolveVideoEngine(name);
}
