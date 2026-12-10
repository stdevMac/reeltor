import { describe, expect, it, vi } from 'vitest';
import { maybeSeedDemoThreadFailureSoft } from './threads';

describe('maybeSeedDemoThreadFailureSoft', () => {
  it('does not block the inbox when demo ensure or repair fails', async () => {
    const error = new Error('database unavailable');
    const ensure = vi.fn(async () => {
      throw error;
    });
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(maybeSeedDemoThreadFailureSoft('user-1', 'en', ensure)).resolves.toBeUndefined();

    expect(ensure).toHaveBeenCalledWith('user-1', 'en');
    expect(log).toHaveBeenCalledWith('[inbox] demo ensure/repair failed', {
      userId: 'user-1',
      err: error,
    });
    log.mockRestore();
  });
});
