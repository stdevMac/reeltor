import { afterEach, describe, expect, it, vi } from 'vitest';
import { deliverAssistantSupportEmail } from '../src/assistant-support-email.js';

describe('deliverAssistantSupportEmail', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('reuses the durable outbox key as the provider idempotency key', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test');
    vi.stubEnv('ADMIN_EMAILS', 'ops@example.com');
    let sentInit: RequestInit | undefined;
    const fetchImpl = (async (_input, init) => {
      sentInit = init;
      return new Response('{}', { status: 200 });
    }) satisfies typeof fetch;
    const markNotified = vi.fn(async () => {});

    const payload = {
      escalationId: 'esc-1',
      userId: 'user-1',
      issue: '<urgent> help',
    };
    await deliverAssistantSupportEmail(payload, 'ops-support_request-1', {
      fetchImpl,
      loadUserEmail: async () => 'user@example.com',
      markNotified,
    });

    expect(sentInit?.headers).toMatchObject({
      'idempotency-key': 'ops-support_request-1',
    });
    expect(String(sentInit?.body)).toContain('&lt;urgent&gt; help');
    expect(markNotified).toHaveBeenCalledWith('esc-1');
  });

  it('does not mark delivered when the provider rejects the request', async () => {
    vi.stubEnv('RESEND_API_KEY', 're_test');
    vi.stubEnv('ADMIN_EMAILS', 'ops@example.com');
    const markNotified = vi.fn(async () => {});

    await expect(
      deliverAssistantSupportEmail(
        { escalationId: 'esc-2', userId: 'user-2', issue: 'help' },
        'ops-support_request-2',
        {
          fetchImpl: async () => new Response('unavailable', { status: 503 }),
          loadUserEmail: async () => null,
          markNotified,
        },
      ),
    ).rejects.toThrow('support email rejected (503)');
    expect(markNotified).not.toHaveBeenCalled();
  });
});
