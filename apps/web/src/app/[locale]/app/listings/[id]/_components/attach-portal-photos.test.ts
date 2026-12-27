import { describe, expect, it, vi } from 'vitest';
import { attachPortalPhotos } from './attach-portal-photos';

function run(statuses: unknown[], attach: Response = Response.json({ attached: 2 })) {
  const calls: string[] = [];
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.endsWith('/attach-import')) return attach;
    const next = statuses.length > 1 ? statuses.shift() : statuses[0];
    if (next instanceof Error) throw next;
    return Response.json(next);
  }) as unknown as typeof fetch;
  return {
    calls,
    outcome: attachPortalPhotos('l1', 'imp', { fetchImpl, wait: async () => {} }),
  };
}

describe('attachPortalPhotos', () => {
  it('waits for the scrape and the download before attaching once', async () => {
    const { calls, outcome } = run([
      { status: 'pending' },
      new TypeError('offline'),
      { status: 'succeeded', photoStatus: 'downloading' },
      { status: 'succeeded', photoStatus: 'done' },
    ]);
    await expect(outcome).resolves.toBe('attached');
    expect(calls.filter((url) => url.endsWith('/attach-import'))).toHaveLength(1);
    expect(calls).toHaveLength(5);
  });

  it('stops on a failed scrape or an unknown import id', async () => {
    await expect(run([{ status: 'failed' }]).outcome).resolves.toBe('failed');
    await expect(run([{ status: null }]).outcome).resolves.toBe('failed');
  });

  it('tells an empty gallery apart from a failed download', async () => {
    const empty = () => Response.json({ error: 'no_photos' }, { status: 409 });
    await expect(
      run([{ status: 'succeeded', photoStatus: null }], empty()).outcome,
    ).resolves.toBe('no_photos');
    await expect(
      run([{ status: 'succeeded', photoStatus: 'failed' }], empty()).outcome,
    ).resolves.toBe('failed');
  });

  it('gives up when the worker never picks the job up', async () => {
    await expect(run([{ status: 'pending' }]).outcome).resolves.toBe('timeout');
  });
});
