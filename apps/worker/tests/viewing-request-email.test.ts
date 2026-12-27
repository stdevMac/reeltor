import { describe, expect, it, vi } from 'vitest';
import { deliverViewingRequestEmail } from '../src/viewing-request-email';

const payload = {
  to: 'agent@example.com',
  agentDisplayName: 'Maya',
  agentLocale: 'en' as const,
  buyerName: 'Ana',
  whenText: 'Sat, 8 Aug, 17:00',
  listingLabel: '123 Main',
  inboxHref: 'https://example.com/en/app/inbox',
};

describe('durable viewing-request email', () => {
  it('throws on provider failure so outbox retries with the same idempotency key', async () => {
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('temporary', { status: 503 }))
      .mockResolvedValueOnce(new Response('{}', { status: 200 }));

    await expect(deliverViewingRequestEmail(payload, 'viewing-request_v1', {
      fetchImpl, apiKey: 're_test', from: 'Realtor <x@example.com>',
    })).rejects.toThrow('viewing request email rejected (503)');
    await expect(deliverViewingRequestEmail(payload, 'viewing-request_v1', {
      fetchImpl, apiKey: 're_test', from: 'Realtor <x@example.com>',
    })).resolves.toBeUndefined();

    expect(fetchImpl).toHaveBeenCalledTimes(2);
    for (const call of fetchImpl.mock.calls) {
      expect(call[1]?.headers).toMatchObject({
        'idempotency-key': 'viewing-request_v1',
      });
    }
  });
});

describe('viewing request email calendar attachment', () => {
  const basePayload = {
    to: 'agent@example.com',
    agentDisplayName: 'Maya',
    agentLocale: 'en' as const,
    buyerName: 'Ana',
    whenText: 'Sat, 8 Aug, 17:00',
    listingLabel: '123 Main',
    inboxHref: 'https://example.com/en/app/inbox',
  };

  it('attaches a text/calendar part when the payload carries calendar data', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    await deliverViewingRequestEmail(
      {
        ...basePayload,
        calendar: {
          viewingId: 'v1',
          startAtIso: '2026-07-30T18:00:00Z',
          endAtIso: '2026-07-30T18:30:00Z',
        },
      },
      'k1',
      { fetchImpl, apiKey: 'k' },
    );
    const body = JSON.parse(fetchImpl.mock.calls[0]![1].body);
    expect(body.attachments[0].filename).toBe('viewing.ics');
    expect(
      Buffer.from(body.attachments[0].content, 'base64').toString('utf8'),
    ).toContain('DTSTART:20260730T180000Z');
  });

  it('sends a CANCEL calendar part when the hold is terminal', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    await deliverViewingRequestEmail(
      {
        ...basePayload,
        calendar: {
          viewingId: 'v1',
          startAtIso: '2026-07-30T18:00:00Z',
          endAtIso: '2026-07-30T18:30:00Z',
          method: 'CANCEL',
          sequence: 1,
        },
      },
      'k-cancel',
      { fetchImpl, apiKey: 'k' },
    );
    const body = JSON.parse(fetchImpl.mock.calls[0]![1].body);
    expect(body.subject).toMatch(/cancelled/i);
    const ics = Buffer.from(body.attachments[0].content, 'base64').toString('utf8');
    expect(ics).toContain('METHOD:CANCEL');
    expect(ics).toContain('STATUS:CANCELLED');
  });

  it('sends no attachments key for a legacy payload', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    await deliverViewingRequestEmail(basePayload, 'k2', {
      fetchImpl,
      apiKey: 'k',
    });
    expect(JSON.parse(fetchImpl.mock.calls[0]![1].body).attachments).toBeUndefined();
  });
});

describe('viewing cancelled email', () => {
  it('escapes the anonymous buyer name in the body and localizes the calendar entry', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({ ok: true });
    await deliverViewingRequestEmail(
      {
        ...payload,
        agentLocale: 'es-AR',
        buyerName: '<a href="https://evil.example">Ana</a>',
        calendar: {
          viewingId: 'v1',
          startAtIso: '2026-07-30T18:00:00Z',
          endAtIso: '2026-07-30T18:30:00Z',
          method: 'CANCEL',
        },
      },
      'k-cancel',
      { fetchImpl, apiKey: 'k' },
    );
    const body = JSON.parse(fetchImpl.mock.calls[0]![1].body);
    expect(body.html).not.toContain('<a href="https://evil.example">');
    expect(body.html).toContain('&lt;a href=');
    const ics = Buffer.from(body.attachments[0].content, 'base64').toString();
    expect(ics).toContain('SUMMARY:Visita: 123 Main');
    expect(ics).not.toContain('SUMMARY:Viewing');
  });
});
