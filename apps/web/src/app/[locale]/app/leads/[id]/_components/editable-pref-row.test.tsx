// @vitest-environment happy-dom
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { EditablePrefRow } from './editable-pref-row';

const labels = {
  editAria: 'Edit budget',
  saving: 'Saving',
  saved: 'Saved',
  saveError: 'Could not save',
};

describe('EditablePrefRow', () => {
  it('shows the value without edit controls when read-only', () => {
    render(
      <dl>
        <EditablePrefRow
          label="Budget"
          display="$750,000"
          rawValue="750000"
          kind="number"
          action={vi.fn(async () => {})}
          readOnly
          labels={labels}
        />
      </dl>,
    );

    expect(screen.getByText('$750,000')).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('labels the inline edit input with the preference name', () => {
    render(
      <dl>
        <EditablePrefRow
          label="Budget"
          display="$500,000"
          rawValue="500000"
          kind="number"
          action={vi.fn(async () => {})}
          labels={labels}
        />
      </dl>,
    );

    fireEvent.click(screen.getByRole('button', { name: labels.editAria }));

    expect(screen.getByRole('spinbutton', { name: 'Budget' })).toBeTruthy();
  });
});
