import { request, Agent, interceptors } from 'undici';
import { setTimeout as sleep } from 'node:timers/promises';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { env } from './env';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { withRetry, RetryableError } from '@reeltor/storage-notify/retry';
import type { Vibe } from './types';

// Video generation runs through OpenRouter's async video API, which hosts the
// Google Veo models (and others) behind a single billing relationship — this
// sidesteps the Google AI Studio Veo quota that was 429-ing every generation.
const DEFAULT_VIDEOS_ENDPOINT = 'https://openrouter.ai/api/v1/videos';

async function resolveLiveVideoConfig(): Promise<{
  apiKey: string;
  endpoint: string;
}> {
  let live: {
    VIDEO_API_KEY?: string;
    VIDEO_BASE_URL?: string;
    LLM_API_KEY?: string;
  } = {};
  try {
    const mod = await import('@reeltor/db');
    if (typeof mod.getSettings === 'function') {
      live = await mod.getSettings(['VIDEO_API_KEY', 'VIDEO_BASE_URL', 'LLM_API_KEY']);
    }
  } catch {
    // DB-free unit tests fall back to process.env / env.
  }

  const apiKey = [
    live.VIDEO_API_KEY,
    process.env.VIDEO_API_KEY,
    live.LLM_API_KEY,
    process.env.LLM_API_KEY,
    process.env.OPENROUTER_API_KEY,
    env.VIDEO_API_KEY,
    env.OPENROUTER_API_KEY,
  ]
    .map((v) => v?.trim())
    .find((v) => Boolean(v)) ?? '';

  const explicitEndpoint = process.env.VEO_VIDEOS_ENDPOINT?.trim();
  if (explicitEndpoint) {
    return { apiKey, endpoint: explicitEndpoint };
  }
  const baseUrl = [live.VIDEO_BASE_URL, process.env.VIDEO_BASE_URL, env.VIDEO_BASE_URL]
    .map((v) => v?.trim())
    .find((v) => Boolean(v));
  if (baseUrl) {
    const trimmed = baseUrl.replace(/\/+$/, '');
    return {
      apiKey,
      endpoint: trimmed.endsWith('/videos') ? trimmed : `${trimmed}/videos`,
    };
  }
  return { apiKey, endpoint: DEFAULT_VIDEOS_ENDPOINT };
}

const MAX_POLL_MS = 8 * 60 * 1000;
const POLL_INTERVAL_MS = 8_000;

// M7: the submit POST is NON-idempotent and bills the moment OpenRouter accepts
// it, so it is issued exactly once (no withRetry) under an AbortSignal timeout
// that bounds a hung connection. Default 30s; VEO_SUBMIT_TIMEOUT_MS overrides it
// (optional — has a default, so NOT operator-required).
const DEFAULT_SUBMIT_TIMEOUT_MS = 30_000;
function submitTimeoutMs(): number {
  const raw = Number(process.env.VEO_SUBMIT_TIMEOUT_MS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_SUBMIT_TIMEOUT_MS;
}

export interface VeoOptions {
  prompt: string;
  // OpenRouter fetches the first frame from a public HTTPS URL, so the R2 key
  // is resolved to its public custom-domain URL. imageUrl lets callers pass a
  // ready URL directly (and keeps the function testable without R2).
  imageR2Key?: string;
  imageUrl?: string;
}

export interface VeoClip {
  localPath: string;
}

const VIBE_PROMPTS: Record<Vibe, string> = {
  cinematic:
    'Cinematic slow camera pan across this real estate property. Subtle depth of field. Warm natural light. Photoreal architecture. Smooth dolly motion. No people in frame.',
  warm:
    'Warm golden-hour aesthetic. Soft slow camera glide through this real estate property. Lived-in feel. Inviting natural light. Photoreal. No people in frame.',
  modern:
    'Crisp modern editorial look. Slow architectural reveal of this property. High contrast, clean lines. Cool daylight. Photoreal. No people in frame.',
};

// OpenRouter's content URL (`/videos/{id}/content`) 302-redirects to object
// storage, so compose a dispatcher that follows redirects via the interceptor
// (undici 6 removed request()'s `maxRedirections` option). Module-level so the
// connection pool is reused across clips.
const redirectDispatcher = new Agent().compose(
  interceptors.redirect({ maxRedirections: 5 }),
);

/**
 * Download the finished video from an OpenRouter content / unsigned URL,
 * following the redirect to storage. The OpenRouter key authorizes the initial
 * request. Throws with the status code on a non-200.
 */
// Bound hung downloads so a stalled content/CDN transfer cannot pin a worker
// slot past MAX_POLL_MS. 5 min covers large redirects; not env-overridable —
// operators should not raise this to paper over a wedged upstream.
const DOWNLOAD_TIMEOUT_MS = 300_000;
// Per-poll GET budget. The outer MAX_POLL_MS loop still owns generation
// deadline; this only aborts a single hung poll response.
const POLL_REQUEST_TIMEOUT_MS = 60_000;

// An AbortSignal.timeout firing surfaces (via undici) as the signal's reason: a
// DOMException named 'TimeoutError' (or 'AbortError' for a manual abort), or an
// undici error coded 'UND_ERR_ABORTED'. None of these carry the ECONNRESET /
// ETIMEDOUT message tokens withRetry keys off, so they need explicit detection.
function isAbortOriginatedError(err: unknown): boolean {
  if (err == null || typeof err !== 'object') return false;
  const name = (err as { name?: unknown }).name;
  const code = (err as { code?: unknown }).code;
  return name === 'TimeoutError' || name === 'AbortError' || code === 'UND_ERR_ABORTED';
}

// Distinguishes a hung-poll RetryableError (converted from an abort) from a 5xx
// RetryableError: once withRetry exhausts, repeated hangs end the generation,
// while a 5xx keeps polling until the deadline.
const HUNG_POLL_MARKER = 'video poll: request aborted';

export async function downloadVideoContent(
  url: string,
  apiKeyOverride?: string,
): Promise<Buffer> {
  const apiKey = apiKeyOverride ?? (await resolveLiveVideoConfig()).apiKey;
  let dl;
  try {
    dl = await request(url, {
      headers: apiKey ? { authorization: `Bearer ${apiKey}` } : {},
      dispatcher: redirectDispatcher,
      signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS),
    });
  } catch (err) {
    // By the time a download runs, the generation has already completed and
    // billed. A BullMQ job retry would re-submit a fresh generation (a
    // guaranteed second bill), so a hung transfer fails NON-retryable — mirror
    // veoTimeoutError rather than let process-video.ts classify it as retryable.
    if (isAbortOriginatedError(err)) {
      throw Object.assign(
        new Error('video download: hung transfer aborted after 300s'),
        { retryable: false as const },
      );
    }
    throw err;
  }
  if (dl.statusCode !== 200) {
    throw new Error(`video download ${dl.statusCode}: ${await dl.body.text()}`);
  }
  return Buffer.from(await dl.body.arrayBuffer());
}

export function buildPrompt(vibe: Vibe, extra?: string): string {
  const base = VIBE_PROMPTS[vibe];
  return extra ? `${base} ${extra}` : base;
}

async function resolveImageUrl(opts: VeoOptions): Promise<string> {
  if (opts.imageUrl) return opts.imageUrl;
  if (opts.imageR2Key) {
    // Public bucket base when configured, else a signed bucket URL or this
    // app's own media proxy, so local storage works too.
    const url = await publicDownload(opts.imageR2Key);
    if (!url.startsWith('https://')) {
      throw new Error(
        'veo: the photo has no public https URL for OpenRouter to fetch. Set APP_URL to the public https address, or configure S3_PUBLIC_BASE_URL.',
      );
    }
    return url;
  }
  throw new Error('veo: no image input (imageUrl or imageR2Key required)');
}

interface SubmitResponse {
  id?: string;
  polling_url?: string;
  status?: string;
  error?: { message?: string } | string;
}

interface PollResponse {
  status?: string;
  unsigned_urls?: string[];
  error?: { message?: string } | string;
}

function errText(e: { message?: string } | string | undefined): string {
  if (!e) return 'unknown';
  return typeof e === 'string' ? e : (e.message ?? 'unknown');
}

/**
 * Build the poll-deadline error for a Veo generation (L39).
 *
 * Marked NON-retryable (`retryable: false`). When the poll deadline is hit on
 * the FIRST clip, no clip has landed so process-video.ts would otherwise
 * classify the failure as retryable (`!clipsDone`) and BullMQ would re-run the
 * job — POSTing a brand-new Veo generation. The original submit has no
 * idempotency key and the abandoned job can still complete (and bill)
 * server-side, so a retry double-bills. The explicit non-retryable marker is
 * honored by process-video.ts's catch (`explicitlyNonRetryable`), failing the
 * job permanently instead of re-spending. It is a plain Error (not a
 * RetryableError) so withRetry inside generateClip never retries it either.
 */
export function veoTimeoutError(deadlineSeconds: number): Error {
  return Object.assign(
    new Error(`video: timeout after ${deadlineSeconds}s`),
    { retryable: false as const },
  );
}

export async function generateClip(opts: VeoOptions): Promise<VeoClip> {
  const { apiKey, endpoint } = await resolveLiveVideoConfig();
  if (!apiKey) {
    throw new Error(
      'veo: VIDEO_API_KEY / LLM_API_KEY / OPENROUTER_API_KEY is not configured',
    );
  }
  const imageUrl = await resolveImageUrl(opts);

  // M7: Submit the async generation job EXACTLY ONCE — no withRetry. The submit
  // is non-idempotent (it bills the moment OpenRouter accepts it) and has no
  // idempotency key, so retrying a post-accept blip would resubmit and
  // double-bill. A transient error here must surface; an upstream BullMQ retry
  // (only when no clip has landed yet) is the single sanctioned re-submit path.
  // AbortSignal.timeout bounds a hung connection so a stuck submit can't pin the
  // worker. (We don't send an Idempotency-Key: OpenRouter's video API does not
  // document honoring one, so a header would be misleading dead weight.)
  const submit = await (async () => {
    try {
      const res = await request(endpoint, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: env.OPENROUTER_VIDEO_MODEL,
          prompt: opts.prompt,
          duration: env.VEO_DURATION_SECONDS,
          aspect_ratio: '16:9',
          frame_images: [
            {
              type: 'image_url',
              image_url: { url: imageUrl },
              frame_type: 'first_frame',
            },
          ],
        }),
        signal: AbortSignal.timeout(submitTimeoutMs()),
      });
      if (res.statusCode !== 200 && res.statusCode !== 202) {
        throw new Error(`video submit ${res.statusCode}: ${await res.body.text()}`);
      }
      return (await res.body.json()) as SubmitResponse;
    } catch (err) {
      // Hung submit may already have been accepted+billed. A TimeoutError is
      // retryable by default on clip 1; mark it non-retryable like H9.
      if (isAbortOriginatedError(err)) {
        throw Object.assign(
          new Error('video submit timeout: request aborted'),
          { retryable: false as const, cause: err },
        );
      }
      throw err;
    }
  })();
  // H9: submit returned 200/202 with an error body — OpenRouter may already have
  // accepted+billed. A plain Error is retryable on the first clip (!clipsDone),
  // so BullMQ would re-submit and re-bill. Mirror veoTimeoutError.
  if (submit.error) {
    throw Object.assign(
      new Error(`video submit error: ${errText(submit.error)}`),
      { retryable: false as const },
    );
  }
  const pollingUrl =
    submit.polling_url ??
    (submit.id ? `${endpoint}/${submit.id}` : undefined);
  // H9: accepted response without a poll handle — same re-bill risk as above.
  if (!pollingUrl) {
    throw Object.assign(new Error('video submit: missing polling_url/id'), {
      retryable: false as const,
    });
  }

  // The submit was accepted, so this generation is billed whatever happens next.
  // Nothing below may surface as retryable: a job retry submits (and bills) a
  // new one.
  try {
    return await awaitClip(pollingUrl, submit.id, endpoint, apiKey);
  } catch (err) {
    throw Object.assign(err instanceof Error ? err : new Error(String(err)), {
      retryable: false as const,
    });
  }
}

async function awaitClip(
  pollingUrl: string,
  jobId: string | undefined,
  endpoint: string,
  apiKey: string,
): Promise<VeoClip> {
  // Poll until the job completes, fails, or we hit the deadline.
  const deadline = Date.now() + MAX_POLL_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_INTERVAL_MS);
    const poll = await (async () => {
      try {
        return await withRetry(async () => {
          let res;
          try {
            res = await request(pollingUrl, {
              headers: { authorization: `Bearer ${apiKey}` },
              signal: AbortSignal.timeout(POLL_REQUEST_TIMEOUT_MS),
            });
          } catch (err) {
            // A single hung poll response aborts on POLL_REQUEST_TIMEOUT_MS. The
            // GET is idempotent and the outer MAX_POLL_MS deadline still bounds
            // total time, so retry it like a 5xx instead of killing the (billed)
            // generation. The marker lets the outer catch tell an exhausted-abort
            // apart from a genuine 5xx once withRetry gives up.
            if (isAbortOriginatedError(err)) {
              throw new RetryableError(`${HUNG_POLL_MARKER}: hung response`, 0, 0);
            }
            throw err;
          }
          if (res.statusCode >= 500) {
            throw new RetryableError(
              `video poll ${res.statusCode}: ${await res.body.text()}`,
              res.statusCode,
              0,
            );
          }
          if (res.statusCode !== 200) {
            throw new Error(`video poll ${res.statusCode}: ${await res.body.text()}`);
          }
          return (await res.body.json()) as PollResponse;
        });
      } catch (err) {
        // If the hung-poll retries exhausted, fail NON-retryable. On the first
        // clip, process-video.ts would otherwise classify `!clipsDone` as
        // retryable and BullMQ would re-run the job, re-submitting a brand-new
        // BILLED generation while the abandoned one can still complete and bill
        // server-side. Mirror veoTimeoutError so the job fails permanently.
        if (err instanceof Error && err.message.startsWith(HUNG_POLL_MARKER)) {
          throw Object.assign(
            new Error('video poll: hung requests aborted after retries'),
            { retryable: false as const },
          );
        }
        // A provider outage does not cancel the generation we paid for: keep
        // polling until the deadline.
        if (err instanceof RetryableError) return null;
        throw err;
      }
    })();
    if (!poll) continue;
    // H9: generation already billed; a retry would submit a brand-new (billed)
    // job. Fail permanently — same rationale as veoTimeoutError (:185-189).
    if (poll.status === 'failed' || poll.error) {
      throw Object.assign(
        new Error(`video generation failed: ${errText(poll.error)}`),
        { retryable: false as const },
      );
    }
    if (poll.status === 'completed') {
      const contentUrl =
        poll.unsigned_urls?.[0] ??
        (jobId ? `${endpoint}/${jobId}/content?index=0` : undefined);
      if (!contentUrl) throw new Error('video: completed but no content URL');
      const buf = await downloadVideoContent(contentUrl, apiKey);
      const localPath = join(
        tmpdir(),
        `veo-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`,
      );
      await writeFile(localPath, buf);
      return { localPath };
    }
  }
  throw veoTimeoutError(MAX_POLL_MS / 1000);
}
