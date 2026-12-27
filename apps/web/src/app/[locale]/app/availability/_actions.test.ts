import { beforeEach, describe, it, expect, vi } from 'vitest';
const { ensureUser, updateSet, updateWhere, updateReturning, revalidatePath, UnauthenticatedError } = vi.hoisted(() => ({
  ensureUser: vi.fn(), updateSet: vi.fn(), updateWhere: vi.fn(), updateReturning: vi.fn(),
  revalidatePath: vi.fn(),
  UnauthenticatedError: class UnauthenticatedError extends Error {},
}));
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);
vi.mock('@/lib/ensure-user', () => ({ ensureUser, UnauthenticatedError }));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
}));
const updateSchedulingSettingsMock = vi.hoisted(() => vi.fn());
vi.mock('@reeltor/scheduling', () => ({
  setAvailabilityWindows: vi.fn(),
  updateSchedulingSettings: (...a: unknown[]) => updateSchedulingSettingsMock(...a),
}));
vi.mock('next/cache', () => ({ revalidatePath }));
vi.mock('@reeltor/db', () => ({
  agentProfile: { userId: 'userId' },
  db: { update: vi.fn(() => ({ set: updateSet })) },
}));
vi.mock('drizzle-orm', () => ({
  and: vi.fn((...parts: unknown[]) => parts),
  eq: vi.fn(() => 'where-user'),
  isNull: vi.fn(() => 'timezone-unset'),
}));
vi.mock('@reeltor/listings', () => ({
  ALLOWED_TIMEZONES: ['America/Argentina/Buenos_Aires', 'America/Sao_Paulo', 'America/New_York', 'UTC'],
}));
vi.mock('@reeltor/i18n', () => ({ isLocale: (value: unknown) => ['en', 'es-AR', 'pt-BR'].includes(String(value)) }));
import { adoptBrowserTimezoneAction, saveAvailabilityAction, saveTimezoneAction } from './_actions';

beforeEach(() => {
  vi.clearAllMocks();
  ensureUser.mockResolvedValue({ id: 'u1' });
  assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
  updateSet.mockReturnValue({ where: updateWhere });
  updateWhere.mockReturnValue({ returning: updateReturning });
  updateReturning.mockResolvedValue([{ userId: 'u1' }]);
});

describe('availability actions — viewer read-only guard', () => {
  it('saveTimezoneAction returns viewer_read_only and does not persist', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    expect(await saveTimezoneAction('en', 'America/New_York')).toEqual({
      ok: false,
      error: 'viewer_read_only',
    });
    expect(updateSet).not.toHaveBeenCalled();
  });

  it('saveAvailabilityAction returns viewer_read_only', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    const res = await saveAvailabilityAction({
      locale: 'en',
      windows: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
      settings: { slotLengthMin: 30, bufferMin: 15, minNoticeHours: 12, horizonDays: 21, holdExpiryHours: 24, reminderLeadMin: 120 },
    });
    expect(res).toEqual({ ok: false, error: 'viewer_read_only' });
  });
});

describe('availability actions — stale session', () => {
  // ensureUser() THROWS when a still-valid JWT resolves to no user row
  // (deleted/purged account). Both actions must answer with the typed
  // `unauthorized` result the editor localizes, never an unhandled throw.
  it.each([
    [
      'saveTimezoneAction',
      () => saveTimezoneAction('en', 'America/New_York'),
    ],
    [
      'saveAvailabilityAction',
      () =>
        saveAvailabilityAction({
          locale: 'en',
          windows: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
          settings: {
            slotLengthMin: 30,
            bufferMin: 15,
            minNoticeHours: 12,
            horizonDays: 21,
            holdExpiryHours: 24,
            reminderLeadMin: 120,
          },
        }),
    ],
  ] as const)('%s returns unauthorized and does not persist', async (_name, run) => {
    ensureUser.mockRejectedValueOnce(new UnauthenticatedError());
    expect(await run()).toEqual({ ok: false, error: 'unauthorized' });
    expect(updateSet).not.toHaveBeenCalled();
    expect(assertNotViewerMock).not.toHaveBeenCalled();
  });
});

describe('saveAvailabilityAction', () => {
  it('rejects a window where start >= end', async () => {
    const res = await saveAvailabilityAction({
      locale: 'en',
      windows: [{ weekday: 1, startMinute: 1080, endMinute: 1020 }],
      settings: { slotLengthMin: 30, bufferMin: 15, minNoticeHours: 12, horizonDays: 21, holdExpiryHours: 24, reminderLeadMin: 120 },
    });
    expect(res.ok).toBe(false);
  });

  it('accepts a valid window + settings', async () => {
    const res = await saveAvailabilityAction({
      locale: 'en',
      windows: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
      settings: { slotLengthMin: 30, bufferMin: 15, minNoticeHours: 12, horizonDays: 21, holdExpiryHours: 24, reminderLeadMin: 120 },
    });
    expect(res.ok).toBe(true);
  });
});

describe('saveAvailabilityAction cache invalidation', () => {
  it('revalidates the locale-prefixed availability route', async () => {
    const res = await saveAvailabilityAction({
      locale: 'es-AR',
      windows: [{ weekday: 1, startMinute: 540, endMinute: 1020 }],
      settings: {
        slotLengthMin: 30,
        bufferMin: 15,
        minNoticeHours: 12,
        horizonDays: 21,
        holdExpiryHours: 24,
        reminderLeadMin: 120,
      },
    });
    expect(res.ok).toBe(true);
    expect(revalidatePath).toHaveBeenCalledWith('/es-AR/app/availability');
    expect(revalidatePath).not.toHaveBeenCalledWith('/app/availability');
  });

  it('rejects an unknown locale instead of invalidating a bogus path', async () => {
    const res = await saveAvailabilityAction({
      locale: 'klingon',
      windows: [],
      settings: {
        slotLengthMin: 30,
        bufferMin: 15,
        minNoticeHours: 12,
        horizonDays: 21,
        holdExpiryHours: 24,
        reminderLeadMin: 120,
      },
    });
    expect(res).toEqual({ ok: false, error: 'save_failed' });
    expect(revalidatePath).not.toHaveBeenCalled();
  });
});

describe('saveTimezoneAction', () => {
  it('rejects a timezone outside the Settings allowlist without persisting', async () => {
    expect(await saveTimezoneAction('en', 'Mars/Olympus')).toEqual({ ok: false, error: 'invalid_timezone' });
    expect(updateSet).not.toHaveBeenCalled();
  });

  it('rejects an unsupported locale before mutating the profile', async () => {
    expect(await saveTimezoneAction('../admin', 'America/New_York')).toEqual({ ok: false, error: 'save_failed' });
    expect(updateSet).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  it('rejects an unauthorized request', async () => {
    ensureUser.mockRejectedValue(new UnauthenticatedError());
    expect(await saveTimezoneAction('en', 'America/Argentina/Buenos_Aires')).toEqual({ ok: false, error: 'unauthorized' });
  });

  it('maps unexpected authentication failures to save_failed', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    ensureUser.mockRejectedValue(new Error('auth backend down'));
    expect(await saveTimezoneAction('en', 'America/Argentina/Buenos_Aires')).toEqual({ ok: false, error: 'save_failed' });
    errorSpy.mockRestore();
  });

  it('persists only the timezone for the current profile', async () => {
    expect(await saveTimezoneAction('es-AR', 'America/Argentina/Buenos_Aires')).toEqual({ ok: true });
    expect(updateSet).toHaveBeenCalledWith({ timezone: 'America/Argentina/Buenos_Aires' });
    expect(updateWhere).toHaveBeenCalledWith('where-user');
    expect(updateReturning).toHaveBeenCalledWith({ userId: 'userId' });
  });

  it('fails without revalidating when the user has no profile row', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    updateReturning.mockResolvedValue([]);
    expect(await saveTimezoneAction('en', 'America/New_York')).toEqual({ ok: false, error: 'save_failed' });
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('logs and fails when an anomalous update returns multiple rows', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    updateReturning.mockResolvedValue([{ userId: 'u1' }, { userId: 'u1' }]);
    expect(await saveTimezoneAction('en', 'America/New_York')).toEqual({ ok: false, error: 'save_failed' });
    expect(errorSpy).toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('returns a typed failure when persistence fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    updateReturning.mockRejectedValue(new Error('db down'));
    expect(await saveTimezoneAction('pt-BR', 'America/Sao_Paulo')).toEqual({ ok: false, error: 'save_failed' });
    errorSpy.mockRestore();
  });
});

describe('bookings master switch', () => {
  it('persists bookingsEnabledDefault=false', async () => {
    const res = await saveAvailabilityAction({
      locale: 'en',
      windows: [],
      settings: {
        slotLengthMin: 30,
        bufferMin: 15,
        minNoticeHours: 12,
        horizonDays: 21,
        holdExpiryHours: 24,
        reminderLeadMin: 120,
        bookingsEnabledDefault: false,
      },
    });
    expect(res.ok).toBe(true);
    expect(updateSchedulingSettingsMock).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ bookingsEnabledDefault: false }),
    );
  });

  it('rejects a non-boolean master switch', async () => {
    const res = await saveAvailabilityAction({
      locale: 'en',
      windows: [],
      settings: {
        slotLengthMin: 30,
        bufferMin: 15,
        minNoticeHours: 12,
        horizonDays: 21,
        holdExpiryHours: 24,
        reminderLeadMin: 120,
        bookingsEnabledDefault: 'yes',
      },
    });
    expect(res).toEqual({ ok: false, error: 'invalid_settings' });
  });
});

describe('adoptBrowserTimezoneAction', () => {
  it('fills an unset timezone only, and accepts browser aliases', async () => {
    expect(await adoptBrowserTimezoneAction('America/Buenos_Aires')).toBe(true);
    expect(updateSet).toHaveBeenCalledWith({ timezone: 'America/Argentina/Buenos_Aires' });
    expect(updateWhere).toHaveBeenCalledWith(['where-user', 'timezone-unset']);
  });

  it('ignores a zone it cannot match', async () => {
    expect(await adoptBrowserTimezoneAction('Not/AZone')).toBe(false);
    expect(updateSet).not.toHaveBeenCalled();
  });
});
