import { describe, expect, it, vi } from 'vitest';
import { googleCalendarProvider, parseGoogleFreeBusy } from './google';

const tokens = {
  accessToken: 'at',
  refreshToken: 'rt',
  expiresAt: new Date('2030-01-01T00:00:00Z'),
};

describe('parseGoogleFreeBusy', () => {
  it('flattens every calendar busy array into merged intervals', () => {
    const busy = parseGoogleFreeBusy({
      calendars: {
        primary: {
          busy: [
            { start: '2026-07-30T10:00:00Z', end: '2026-07-30T11:00:00Z' },
            { start: '2026-07-30T10:30:00Z', end: '2026-07-30T12:00:00Z' },
          ],
        },
      },
    });
    expect(busy).toHaveLength(1);
    expect(busy[0]!.endUtc.toISOString()).toBe('2026-07-30T12:00:00.000Z');
  });

  it('returns an empty list for a malformed body instead of throwing', () => {
    expect(parseGoogleFreeBusy(null)).toEqual([]);
    expect(parseGoogleFreeBusy({ calendars: { primary: {} } })).toEqual([]);
    expect(
      parseGoogleFreeBusy({
        calendars: { primary: { busy: [{ start: 'x' }] } },
      }),
    ).toEqual([]);
  });
});

describe('googleCalendarProvider.refresh', () => {
  it('returns null when Google reports the grant is revoked', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: false,
      status: 400,
      text: async () => '{"error":"invalid_grant"}',
    });
    await expect(
      googleCalendarProvider.refresh('rt', {
        fetchImpl,
        clientId: 'c',
        clientSecret: 's',
      }),
    ).resolves.toBeNull();
  });

  it('throws on a transient failure so the job retries instead of disconnecting', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 503, text: async () => 'busy' });
    await expect(
      googleCalendarProvider.refresh('rt', {
        fetchImpl,
        clientId: 'c',
        clientSecret: 's',
      }),
    ).rejects.toThrow(/503/);
  });
});

describe('googleCalendarProvider.upsertEvent', () => {
  it('PATCHes an existing event and POSTs a new one', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue({ ok: true, json: async () => ({ id: 'evt1' }) });
    await googleCalendarProvider.upsertEvent({
      tokens,
      calendarId: 'primary',
      event: {
        externalEventId: 'evt1',
        summary: 'Viewing',
        startUtc: new Date('2026-07-30T18:00:00Z'),
        endUtc: new Date('2026-07-30T18:30:00Z'),
        sourceId: 'v1',
      },
      fetchImpl,
    });
    expect(fetchImpl.mock.calls[0]![1].method).toBe('PATCH');

    fetchImpl.mockClear();
    await googleCalendarProvider.upsertEvent({
      tokens,
      calendarId: 'primary',
      event: {
        externalEventId: null,
        summary: 'Viewing',
        startUtc: new Date('2026-07-30T18:00:00Z'),
        endUtc: new Date('2026-07-30T18:30:00Z'),
        sourceId: 'v1',
      },
      fetchImpl,
    });
    expect(fetchImpl.mock.calls[0]![1].method).toBe('POST');
  });
});

describe('googleCalendarProvider.deleteEvent', () => {
  it('treats a 404/410 as already deleted', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValue({ ok: false, status: 410, text: async () => '' });
    await expect(
      googleCalendarProvider.deleteEvent({
        tokens,
        calendarId: 'primary',
        externalEventId: 'gone',
        fetchImpl,
      }),
    ).resolves.toBeUndefined();
  });
});

describe('google calendar failure handling', () => {
  it('rejects a 200 freeBusy whose calendar could not be read', async () => {
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        calendars: { primary: { errors: [{ reason: 'notFound' }], busy: [] } },
      }),
    });
    await expect(
      googleCalendarProvider.listBusy({
        tokens,
        calendarId: 'primary',
        fromUtc: new Date('2026-07-30T00:00:00Z'),
        toUtc: new Date('2026-07-31T00:00:00Z'),
        fetchImpl,
      }),
    ).rejects.toThrow(/notFound/);
  });

  it.each([404, 410])('recreates an event the agent deleted (%i)', async (status) => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce({ ok: false, status, text: async () => '' })
      .mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ id: 'evt2' }) });
    const id = await googleCalendarProvider.upsertEvent({
      tokens,
      calendarId: 'primary',
      event: {
        externalEventId: 'evt1',
        summary: 'Viewing',
        startUtc: new Date('2026-07-30T18:00:00Z'),
        endUtc: new Date('2026-07-30T18:30:00Z'),
        sourceId: 'v1',
      },
      fetchImpl,
    });
    expect(id).toBe('evt2');
    expect(fetchImpl.mock.calls[1]![1].method).toBe('POST');
  });
});
