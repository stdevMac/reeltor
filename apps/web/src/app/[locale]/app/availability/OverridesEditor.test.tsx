// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { localDateYmd } from '@/lib/day-range';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import { OverridesEditor } from './OverridesEditor';

const saveMock = vi.fn().mockResolvedValue({ ok: true });
vi.mock('./_actions', () => ({
  saveOverridesAction: (...a: unknown[]) => saveMock(...a),
}));

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

const labels = {
  dateOverrides: 'Date overrides',
  dateOverridesHint: 'Block specific dates.',
  addOverride: 'Add date',
  overrideWholeDay: 'Whole day',
  overrideLabel: 'Label',
  overrideDate: 'Date',
  addHolidays: 'Add holidays',
  holidaysUnavailable: 'No holidays',
  overrideRemove: 'Remove',
  overridesSaved: 'Overrides saved.',
  overridesSaveError: 'Could not save overrides.',
  from: 'From',
  to: 'To',
  saveButton: 'Save',
  saving: 'Saving…',
};

function renderEditor(
  props: Partial<ComponentProps<typeof OverridesEditor>> = {},
) {
  return render(
    <OverridesEditor
      locale="en"
      timezone="UTC"
      initial={[]}
      holidayPresets={[]}
      labels={labels}
      {...props}
    />,
  );
}

describe('OverridesEditor', () => {
  it('defaults a new row to the agent-local calendar date, not UTC', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-07T02:30:00.000Z'));
    render(
      <OverridesEditor
        locale="en"
        timezone="America/Argentina/Buenos_Aires"
        initial={[]}
        holidayPresets={[]}
        labels={labels}
      />,
    );
    fireEvent.click(screen.getByText('Add date'));
    expect(
      (screen.getByDisplayValue('2026-09-06') as HTMLInputElement).value,
    ).toBe(localDateYmd('America/Argentina/Buenos_Aires'));
  });

  it('adds a date row', () => {
    renderEditor();
    fireEvent.click(screen.getByText('Add date'));
    expect(screen.getAllByTestId('override-row')).toHaveLength(1);
  });

  it('seeds a new override with the timezone-local date, not UTC', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-07T01:00:00Z'));
    renderEditor({ timezone: 'America/Argentina/Buenos_Aires' });
    fireEvent.click(screen.getByText('Add date'));
    expect(screen.getByDisplayValue('2026-09-06')).toBeDefined();
  });

  it('hides time inputs when whole-day is checked', () => {
    renderEditor({
      initial: [
        {
          localDate: '2026-12-25',
          kind: 'block',
          startMinute: 540,
          endMinute: 1020,
          label: null,
        },
      ],
    });
    expect(screen.getByDisplayValue('09:00')).toBeDefined();
    fireEvent.click(screen.getByLabelText('Whole day'));
    expect(screen.queryByDisplayValue('09:00')).toBeNull();
  });

  it('adds holidays without duplicating existing dates', () => {
    renderEditor({
      initial: [
        {
          localDate: '2026-12-25',
          kind: 'block',
          startMinute: null,
          endMinute: null,
          label: 'Navidad',
        },
      ],
      holidayPresets: [
        {
          localDate: '2026-12-25',
          kind: 'block',
          startMinute: null,
          endMinute: null,
          label: 'Navidad',
        },
        {
          localDate: '2026-05-25',
          kind: 'block',
          startMinute: null,
          endMinute: null,
          label: 'Revolución de Mayo',
        },
      ],
    });
    fireEvent.click(screen.getByText('Add holidays'));
    expect(screen.getAllByTestId('override-row')).toHaveLength(2);
    expect(screen.getByDisplayValue('Revolución de Mayo')).toBeDefined();
  });

  it('posts the overrides array on save', async () => {
    renderEditor({
      initial: [
        {
          localDate: '2026-07-30',
          kind: 'block',
          startMinute: null,
          endMinute: null,
          label: 'Away',
        },
      ],
    });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => {
      expect(saveMock).toHaveBeenCalledWith({
        locale: 'en',
        overrides: [
          {
            localDate: '2026-07-30',
            kind: 'block',
            startMinute: null,
            endMinute: null,
            label: 'Away',
          },
        ],
      });
    });
  });

  it('shows the translated save-error copy', async () => {
    saveMock.mockResolvedValueOnce({ ok: false, code: 'unknown' });
    renderEditor({
      initial: [
        {
          localDate: '2026-07-30',
          kind: 'block',
          startMinute: null,
          endMinute: null,
          label: 'Away',
        },
      ],
    });
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() => {
      expect(screen.getByText('Could not save overrides.')).toBeDefined();
    });
  });

  it('reports a save whose request fails outright', async () => {
    saveMock.mockRejectedValueOnce(new Error('network down'));
    renderEditor();
    fireEvent.click(screen.getByText('Add date'));
    fireEvent.click(screen.getByText('Save'));
    await waitFor(() =>
      expect(screen.getByText('Could not save overrides.')).toBeDefined(),
    );
    expect(screen.queryByText('Overrides saved.')).toBeNull();
  });

  it('keeps the date field while a date is typed', () => {
    renderEditor({
      initial: [{ localDate: '2026-06-28', kind: 'block', startMinute: null, endMinute: null, label: null }],
    });
    const field = screen.getByLabelText('Date');
    fireEvent.change(field, { target: { value: '2026-01-28' } });
    expect(screen.getByLabelText('Date')).toBe(field);
  });
});
