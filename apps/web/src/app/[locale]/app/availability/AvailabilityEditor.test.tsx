// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_actions', () => ({
  saveAvailabilityAction: vi.fn(async () => ({ ok: true })),
  saveOverridesAction: vi.fn(async () => ({ ok: true })),
}));

import { saveAvailabilityAction, saveOverridesAction } from './_actions';
import { AvailabilityEditor } from './AvailabilityEditor';

const LABELS = {
  title: 'Availability',
  description: 'Set your showing windows.',
  timezoneNote: 'Timezone',
  timezoneHint: 'Used for viewing times.',
  timezoneSave: 'Save timezone',
  timezoneSaving: 'Saving timezone…',
  timezoneSaved: 'Timezone saved.',
  timezoneInvalid: 'Choose a valid timezone.',
  timezoneUnauthorized: 'Sign in again.',
  timezoneError: 'Could not save timezone.',
  weeklyWindows: 'Weekly windows',
  bookingsEnabled: 'Let buyers book viewings',
  bookingsEnabledHint: 'Buyers can pick open times.',
  bookingsDisabledWarning: 'Booking is off.',
  emptyWindows: 'No windows yet.',
  addWindow: 'Add window',
  day: 'Day',
  from: 'From',
  to: 'To',
  remove: 'Remove',
  bookingRules: 'Booking rules',
  bookingRulesHint: 'Advanced scheduling rules.',
  slotLength: 'Slot length',
  slotLengthHint: 'Minutes per showing.',
  buffer: 'Buffer',
  bufferHint: 'Minutes between showings.',
  minNotice: 'Minimum notice',
  minNoticeHint: 'Hours before a showing.',
  horizon: 'Booking horizon',
  horizonHint: 'Days ahead.',
  holdExpiry: 'Hold expiry',
  holdExpiryHint: 'Hours before a hold expires.',
  reminderLead: 'Reminder lead',
  reminderLeadHint: 'Minutes before reminder.',
  saveButton: 'Save availability',
  saving: 'Saving...',
  saved: 'Saved',
  saveError: 'Could not save.',
  saveErrorUnauthorized: 'Sign in again.',
  saveErrorInvalidWindows: 'Fix the windows.',
  saveErrorInvalidSettings: 'Fix the settings.',
  windowEndBeforeStart: 'End must be after start.',
  days: ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'],
};

afterEach(() => {
  cleanup();
});

describe('AvailabilityEditor', () => {
  it('keeps timezone setup in the inline control without a settings detour', () => {
    render(
      <AvailabilityEditor
        timezone="UTC"
        locale="en"
        timezones={['UTC', 'America/New_York']}
        timezoneLabelTimestamp={Date.parse('2026-07-12T12:00:00Z')}
        initialSettings={{ slotLengthMin: 30, bufferMin: 15, minNoticeHours: 12, horizonDays: 21, holdExpiryHours: 24, reminderLeadMin: 120, bookingsEnabledDefault: true }}
        initialWindows={[]}
        labels={{ ...LABELS, timezoneUnsetWarning: 'Choose your timezone above, then save it.' }}
      />,
    );

    expect(screen.getByText('Choose your timezone above, then save it.')).toBeTruthy();
    expect(screen.queryByRole('link')).toBeNull();
  });

  it('marks the sticky save bar as bottom-critical UI for cookie consent placement', () => {
    render(
      <AvailabilityEditor
        timezone="America/New_York"
        locale="en"
        timezones={['UTC', 'America/New_York']}
        timezoneLabelTimestamp={Date.parse('2026-07-12T12:00:00Z')}
        initialSettings={{
          slotLengthMin: 30,
          bufferMin: 15,
          minNoticeHours: 12,
          horizonDays: 21,
          holdExpiryHours: 24,
          reminderLeadMin: 120,
          bookingsEnabledDefault: true,
        }}
        initialWindows={[{ weekday: 1, startMinute: 540, endMinute: 1020 }]}
        labels={LABELS}
      />,
    );

    const save = screen.getByRole('button', { name: 'Save availability' });
    expect(save.closest('[data-cookie-consent-avoid-bottom="true"]')).not.toBeNull();
  });

  it('stores blocked dates with the main button, and says when it could not', async () => {
    const day = { localDate: '2027-01-01', kind: 'block' as const, startMinute: null, endMinute: null, label: null };
    render(
      <AvailabilityEditor
        timezone="UTC"
        locale="en"
        timezones={['UTC']}
        timezoneLabelTimestamp={0}
        initialSettings={{ slotLengthMin: 30, bufferMin: 15, minNoticeHours: 12, horizonDays: 21, holdExpiryHours: 24, reminderLeadMin: 120, bookingsEnabledDefault: true }}
        initialWindows={[]}
        holidayPresets={[day]}
        labels={{ ...LABELS, dateOverrides: 'Dates', overridesSaveError: 'Dates not saved.' }}
      />,
    );
    const save = () =>
      fireEvent.click(screen.getAllByRole('button', { name: 'Save availability' }).at(-1)!);
    save();
    await screen.findByText('Saved');
    expect(saveOverridesAction).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Add holidays' }));
    expect(screen.queryByText('Saved')).toBeNull();
    save();
    await screen.findByText('Saved');
    expect(saveOverridesAction).toHaveBeenCalledWith({ locale: 'en', overrides: [day] });

    vi.mocked(saveOverridesAction).mockResolvedValueOnce({ ok: false } as never);
    save();
    await screen.findByText('Dates not saved.');
    expect(saveAvailabilityAction).toHaveBeenCalledTimes(3);
  });
});
