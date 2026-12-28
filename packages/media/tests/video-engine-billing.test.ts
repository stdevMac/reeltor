import { describe, expect, it, vi } from 'vitest';
import { readFile, unlink } from 'node:fs/promises';
import { FalVideoEngine, GoogleVeoVideoEngine, OpenRouterVideoEngine } from '../src/video-engine';

// The clip is billed once the provider accepts the submit. process-video.ts
// lets BullMQ retry a plain error on the first clip, which submits another one.

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

type Step = () => Response;

function scripted(steps: Step[]) {
  const impl = vi.fn(async () => {
    const step = steps[Math.min(impl.mock.calls.length - 1, steps.length - 1)]!;
    return step();
  });
  return impl;
}

const engines = {
  fal: (fetchImpl: typeof fetch) =>
    new FalVideoEngine({ apiKey: 'k', model: 'm', fetchImpl, pollIntervalMs: 1 }),
  google_veo: (fetchImpl: typeof fetch) =>
    new GoogleVeoVideoEngine({ apiKey: 'k', fetchImpl, pollIntervalMs: 1 }),
};

const accepted: Record<keyof typeof engines, Step> = {
  fal: () => json({ request_id: 'r1' }),
  google_veo: () => json({ name: 'operations/1' }),
};

const input = {
  photoBuffer: Buffer.from('x'),
  vibe: 'cinematic' as const,
  clipIndex: 0,
};

const failure = (engine: keyof typeof engines, steps: Step[]) =>
  engines[engine](scripted(steps) as unknown as typeof fetch)
    .generateClip(input)
    .then(
      () => {
        throw new Error('expected a rejection');
      },
      (err: Error & { retryable?: boolean }) => err,
    );

describe.each(['fal', 'google_veo'] as const)('%s billing safety', (name) => {
  it('does not retry a submit that timed out', async () => {
    const err = await failure(name, [
      () => {
        throw new DOMException('timed out', 'TimeoutError');
      },
    ]);
    expect(err.retryable).toBe(false);
  });

  it('leaves a refused submit retryable', async () => {
    const err = await failure(name, [() => json({}, 503)]);
    expect(err.retryable).toBeUndefined();
  });

  it('does not retry the job when polling is rejected after acceptance', async () => {
    const err = await failure(name, [accepted[name], () => json({}, 404)]);
    expect(err.message).toMatch(/poll 404/);
    expect(err.retryable).toBe(false);
  });
});

describe('transient poll failures', () => {
  it('keeps polling through a 503 and a dropped connection', async () => {
    const fetchImpl = scripted([
      accepted.fal,
      () => json({}, 503),
      () => {
        throw new TypeError('fetch failed');
      },
      () => json({ status: 'COMPLETED' }),
      () => json({ video: { url: 'https://cdn.example/v.mp4' } }),
      () => new Response('clip'),
    ]);
    const clip = await engines
      .fal(fetchImpl as unknown as typeof fetch)
      .generateClip(input);
    expect(await readFile(clip.localPath, 'utf8')).toBe('clip');
    await unlink(clip.localPath);
  });

  it('does not retry the job when the finished clip cannot be downloaded', async () => {
    const err = await failure('fal', [
      accepted.fal,
      () => json({ status: 'COMPLETED' }),
      () => json({ video: { url: 'https://cdn.example/v.mp4' } }),
      () => new Response('', { status: 403 }),
    ]);
    expect(err.retryable).toBe(false);
  });
});

it('reports the default OpenRouter model when Compose passes a blank variable', () => {
  vi.stubEnv('OPENROUTER_VIDEO_MODEL', '');
  try {
    expect(new OpenRouterVideoEngine().model).toBe('google/veo-3.1-fast');
  } finally {
    vi.unstubAllEnvs();
  }
});
