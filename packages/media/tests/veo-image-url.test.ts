import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const publicDownload = vi.fn();
vi.mock('@reeltor/storage-notify/r2', () => ({ publicDownload }));
const requestMock = vi.fn();
vi.mock('undici', async (importOriginal) => ({
  ...(await importOriginal<typeof import('undici')>()),
  request: requestMock,
}));

const PRIOR_KEY = process.env.OPENROUTER_API_KEY;
beforeEach(() => {
  process.env.OPENROUTER_API_KEY = 'test-key';
});
afterEach(() => {
  if (PRIOR_KEY === undefined) delete process.env.OPENROUTER_API_KEY;
  else process.env.OPENROUTER_API_KEY = PRIOR_KEY;
});

describe('OpenRouter first-frame URL', () => {
  it('uses the signed app URL when storage has no public base', async () => {
    const url = 'https://homes.example/api/media/photos/1.jpg?sig=x';
    publicDownload.mockResolvedValueOnce(url);
    requestMock.mockRejectedValueOnce(new Error('stop here'));
    const { generateClip } = await import('../src/veo');
    await expect(
      generateClip({ prompt: 'p', imageR2Key: 'photos/1.jpg' }),
    ).rejects.toThrow('stop here');
    expect(requestMock.mock.calls[0]![1].body).toContain(url);
  });

  it('explains what to configure when no https URL exists, before submitting', async () => {
    requestMock.mockClear();
    publicDownload.mockResolvedValueOnce('/api/media/photos/1.jpg');
    const { generateClip } = await import('../src/veo');
    await expect(
      generateClip({ prompt: 'p', imageR2Key: 'photos/1.jpg' }),
    ).rejects.toThrow(/APP_URL/);
    expect(requestMock).not.toHaveBeenCalled();
  });
});
