// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { saveTimezoneAction } = vi.hoisted(() => ({ saveTimezoneAction: vi.fn() }));
vi.mock('../_actions', () => ({ saveTimezoneAction }));
import { TimezoneForm } from './timezone-form';

const labels = {
  label: 'Timezone', hint: 'Used for viewing times.', save: 'Save timezone',
  saving: 'Saving timezone…', saved: 'Timezone saved.', invalid: 'Choose a valid timezone.',
  unauthorized: 'Sign in again.', error: 'Could not save timezone.', warning: 'Timezone is not set.',
  useDetected: 'Use {tz}',
};
const labelTimestamp = Date.parse('2026-07-12T12:00:00Z');

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe('TimezoneForm', () => {
  it('offers the browser timezone as a one-tap save while the profile sits on UTC', async () => {
    const resolved = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ timeZone: 'America/New_York' } as Intl.ResolvedDateTimeFormatOptions);
    saveTimezoneAction.mockResolvedValue({ ok: true });
    render(<TimezoneForm locale="en" initialTimezone="UTC" timezones={['UTC', 'America/New_York']} labelTimestamp={labelTimestamp} labels={labels} />);
    const shortcut = await screen.findByTestId('use-detected-timezone');
    expect(shortcut.textContent).toMatch(/^Use /);
    fireEvent.click(shortcut);
    await waitFor(() => expect(saveTimezoneAction).toHaveBeenCalledWith('en', 'America/New_York'));
    await waitFor(() => expect(screen.queryByText(labels.warning)).toBeNull());
    expect((screen.getByLabelText('Timezone') as HTMLSelectElement).value).toBe('America/New_York');
    resolved.mockRestore();
  });

  it('hides the shortcut when the browser zone is not one we accept', async () => {
    const resolved = vi
      .spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions')
      .mockReturnValue({ timeZone: 'Antarctica/Troll' } as Intl.ResolvedDateTimeFormatOptions);
    render(<TimezoneForm locale="en" initialTimezone="UTC" timezones={['UTC', 'America/New_York']} labelTimestamp={labelTimestamp} labels={labels} />);
    expect(screen.getByText(labels.warning)).toBeTruthy();
    expect(screen.queryByTestId('use-detected-timezone')).toBeNull();
    resolved.mockRestore();
  });

  it('uses one server timestamp for every timezone label across hydration', () => {
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({
      timeZone: 'America/New_York',
    } as Intl.ResolvedDateTimeFormatOptions);
    const format = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    const hydrationTimestamp = Date.parse('2026-03-08T06:59:59Z');

    render(<TimezoneForm locale="en" initialTimezone="UTC" timezones={['UTC', 'America/New_York']} labelTimestamp={hydrationTimestamp} labels={labels} />);

    expect(format).toHaveBeenCalled();
    for (const call of format.mock.calls) {
      expect((call[0] as Date).getTime()).toBe(hydrationTimestamp);
    }
    vi.restoreAllMocks();
  });

  it('shows a text pending state and then removes the UTC warning after success', async () => {
    let resolve!: (value: { ok: true }) => void;
    saveTimezoneAction.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<TimezoneForm locale="en" initialTimezone="UTC" timezones={['UTC', 'America/New_York']} labelTimestamp={labelTimestamp} labels={labels} />);
    expect(screen.getByText(labels.warning)).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Timezone'), { target: { value: 'America/New_York' } });
    fireEvent.click(screen.getByRole('button', { name: labels.save }));
    expect(screen.getByRole('button', { name: labels.saving })).toBeTruthy();
    resolve({ ok: true });
    await waitFor(() => expect(screen.getByText(labels.saved)).toBeTruthy());
    expect(screen.queryByText(labels.warning)).toBeNull();
  });

  it('keeps the warning and displays a localized error after failure', async () => {
    saveTimezoneAction.mockResolvedValue({ ok: false, error: 'invalid_timezone' });
    render(<TimezoneForm locale="en" initialTimezone="UTC" timezones={['UTC', 'America/New_York']} labelTimestamp={labelTimestamp} labels={labels} />);
    fireEvent.click(screen.getByRole('button', { name: labels.save }));
    await waitFor(() => expect(screen.getByText(labels.invalid)).toBeTruthy());
    expect(screen.getByText(labels.warning)).toBeTruthy();
  });

  it('locks the selected timezone and prevents a second save while a request is pending', async () => {
    let resolve!: (value: { ok: true }) => void;
    saveTimezoneAction.mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<TimezoneForm locale="en" initialTimezone="UTC" timezones={['UTC', 'America/New_York']} labelTimestamp={labelTimestamp} labels={labels} />);
    const select = screen.getByLabelText('Timezone') as HTMLSelectElement;
    fireEvent.change(select, { target: { value: 'America/New_York' } });
    const save = screen.getByRole('button', { name: labels.save });
    fireEvent.click(save);
    expect(select.disabled).toBe(true);
    fireEvent.change(select, { target: { value: 'UTC' } });
    fireEvent.click(screen.getByRole('button', { name: labels.saving }));
    expect(saveTimezoneAction).toHaveBeenCalledTimes(1);
    expect(select.value).toBe('America/New_York');
    resolve({ ok: true });
    await waitFor(() => expect(screen.queryByText(labels.warning)).toBeNull());
  });

  it('ignores an older response after newer server props arrive', async () => {
    let resolve!: (value: { ok: true }) => void;
    saveTimezoneAction.mockReturnValue(new Promise((r) => { resolve = r; }));
    const { rerender } = render(<TimezoneForm locale="en" initialTimezone="UTC" timezones={['UTC', 'America/New_York', 'America/Sao_Paulo']} labelTimestamp={labelTimestamp} labels={labels} />);
    fireEvent.change(screen.getByLabelText('Timezone'), { target: { value: 'America/New_York' } });
    fireEvent.click(screen.getByRole('button', { name: labels.save }));
    rerender(<TimezoneForm locale="en" initialTimezone="America/Sao_Paulo" timezones={['UTC', 'America/New_York', 'America/Sao_Paulo']} labelTimestamp={labelTimestamp} labels={labels} />);
    resolve({ ok: true });
    await waitFor(() => expect((screen.getByLabelText('Timezone') as HTMLSelectElement).value).toBe('America/Sao_Paulo'));
    expect(screen.queryByText(labels.saved)).toBeNull();
  });
});
