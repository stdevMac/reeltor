import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Task 15: poll GET and downloadVideoContent must pass AbortSignal.timeout so a
// hung OpenRouter/CDN socket cannot pin a worker slot past MAX_POLL_MS.

const requestMock = vi.fn();

vi.mock('undici', async (importOriginal) => {
  const actual = await importOriginal<typeof import('undici')>();
  return {
    ...actual,
    request: (...args: unknown[]) => requestMock(...args),
  };
});

const PRIOR_KEY = process.env.OPENROUTER_API_KEY;
const PRIOR_ENDPOINT = process.env.VEO_VIDEOS_ENDPOINT;

beforeEach(() => {
  requestMock.mockReset();
  process.env.OPENROUTER_API_KEY = 'test-key';
  vi.resetModules();
});

afterEach(() => {
  if (PRIOR_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = PRIOR_KEY;
  if (PRIOR_ENDPOINT === undefined) delete process.env.VEO_VIDEOS_ENDPOINT;
  else process.env.VEO_VIDEOS_ENDPOINT = PRIOR_ENDPOINT;
});

function jsonBody(data: unknown) {
  return {
    json: async () => data,
    text: async () => JSON.stringify(data),
    arrayBuffer: async () => new ArrayBuffer(0),
  };
}

describe('veo AbortSignal on poll + download (Task 15)', () => {
  it('downloadVideoContent passes AbortSignal.timeout to undici request', async () => {
    const payload = Buffer.from('fake-mp4');
    requestMock.mockResolvedValueOnce({
      statusCode: 200,
      body: {
        async arrayBuffer() {
          return payload.buffer.slice(
            payload.byteOffset,
            payload.byteOffset + payload.byteLength,
          );
        },
        async text() {
          return '';
        },
      },
    });

    const { downloadVideoContent } = await import('../src/veo');
    const buf = await downloadVideoContent('https://example.com/content');
    expect(Buffer.compare(buf, payload)).toBe(0);

    expect(requestMock).toHaveBeenCalledTimes(1);
    const downloadCall = requestMock.mock.calls[0] as unknown as [
      string,
      { signal?: AbortSignal },
    ];
    expect(downloadCall[1].signal).toBeInstanceOf(AbortSignal);
  });

  it('generateClip poll GET passes AbortSignal to undici request', async () => {
    // submit → 202 with polling_url; first poll → completed with content URL;
    // download → bytes. Assert the poll call (2nd request) carries a signal.
    let call = 0;
    requestMock.mockImplementation(async (url: string) => {
      call += 1;
      if (call === 1) {
        // submit
        return {
          statusCode: 202,
          body: jsonBody({
            id: 'vid_1',
            polling_url: 'https://openrouter.example/poll/vid_1',
            status: 'pending',
          }),
        };
      }
      if (String(url).includes('/poll/')) {
        return {
          statusCode: 200,
          body: jsonBody({
            status: 'completed',
            unsigned_urls: ['https://cdn.example/file.mp4'],
          }),
        };
      }
      // download
      const bytes = Buffer.from('clip-bytes');
      return {
        statusCode: 200,
        body: {
          async arrayBuffer() {
            return bytes.buffer.slice(
              bytes.byteOffset,
              bytes.byteOffset + bytes.byteLength,
            );
          },
          async text() {
            return '';
          },
        },
      };
    });

    process.env.VEO_VIDEOS_ENDPOINT = 'https://openrouter.example/api/v1/videos';
    // generateClip sleeps POLL_INTERVAL_MS (8s) before the first poll — real
    // clock; keep the timeout above that.
    const { generateClip } = await import('../src/veo');
    const clip = await generateClip({
      prompt: 'p',
      imageUrl: 'https://example.com/x.jpg',
    });
    expect(clip.localPath).toMatch(/veo-.*\.mp4$/);

    // call 1 = submit, call 2 = poll, call 3 = download
    expect(requestMock).toHaveBeenCalled();
    const pollCall = requestMock.mock.calls.find((c) =>
      String(c[0]).includes('/poll/'),
    );
    expect(pollCall).toBeTruthy();
    const pollOpts = pollCall![1] as { signal?: AbortSignal };
    expect(pollOpts.signal).toBeInstanceOf(AbortSignal);

    const downloadCall = requestMock.mock.calls.find((c) =>
      String(c[0]).includes('cdn.example'),
    );
    expect(downloadCall).toBeTruthy();
    const dlOpts = downloadCall![1] as { signal?: AbortSignal };
    expect(dlOpts.signal).toBeInstanceOf(AbortSignal);
  }, 20_000);
});
