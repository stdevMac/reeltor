import { beforeEach, describe, expect, it, vi } from 'vitest';

const quit = vi.hoisted(() => vi.fn(async () => 'OK'));
const onEvent = vi.hoisted(() => vi.fn());

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: 'agent-1' }),
  UnauthenticatedError: class extends Error {},
}));
vi.mock('@/lib/wa-control', () => ({
  makeWaSubscriber: () => ({ subscriber: { onEvent }, redis: { quit } }),
}));
vi.mock('@reeltor/db', () => ({
  whatsappSessions: {},
  getSettings: async () => ({}),
  db: {
    select: () => ({
      from: () => ({ where: () => ({ limit: async () => [] }) }),
    }),
  },
}));

import { GET } from './route';

function open(signal: AbortSignal) {
  return GET(
    new Request('http://localhost/api/whatsapp/status', {
      headers: { accept: 'text/event-stream' },
      signal,
    }),
  );
}

describe('GET /api/whatsapp/status event stream', () => {
  beforeEach(() => {
    quit.mockClear();
    onEvent.mockReset().mockResolvedValue(undefined);
  });

  it('releases Redis when the client leaves while subscribing', async () => {
    let finish!: () => void;
    onEvent.mockReturnValue(new Promise<void>((r) => (finish = r)));
    const ac = new AbortController();
    await open(ac.signal);
    ac.abort();
    finish();
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  it('releases Redis when the subscribe fails', async () => {
    onEvent.mockRejectedValue(new Error('redis down'));
    await open(new AbortController().signal);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1));
  });

  it('releases Redis when the reader cancels the body', async () => {
    const res = await open(new AbortController().signal);
    await res.body!.cancel();
    expect(quit).toHaveBeenCalledTimes(1);
  });
});
