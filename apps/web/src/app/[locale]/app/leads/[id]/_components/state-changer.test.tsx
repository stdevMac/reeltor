// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StateChanger } from './state-changer';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const labels = {
  soft: 'Soft',
  qualified: 'Qualified',
  aria: 'Lead state',
  error: 'Could not update state',
};

describe('StateChanger', () => {
  it('resyncs the select value when server initial changes and no write is pending', async () => {
    const action = vi.fn(async () => undefined);
    const { rerender } = render(
      <StateChanger initial="soft" action={action} labels={labels} />,
    );

    const select = screen.getByLabelText('Lead state') as HTMLSelectElement;
    expect(select.value).toBe('soft');

    rerender(<StateChanger initial="qualified" action={action} labels={labels} />);

    await waitFor(() => {
      expect((screen.getByLabelText('Lead state') as HTMLSelectElement).value).toBe(
        'qualified',
      );
    });
  });

  it('keeps the optimistic value while a pending write is in flight', async () => {
    let resolveAction: (() => void) | undefined;
    const action = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveAction = resolve;
        }),
    );

    const { rerender } = render(
      <StateChanger initial="soft" action={action} labels={labels} />,
    );

    fireEvent.change(screen.getByLabelText('Lead state'), {
      target: { value: 'qualified' },
    });
    expect((screen.getByLabelText('Lead state') as HTMLSelectElement).value).toBe(
      'qualified',
    );

    // Server still reports soft while the transition is pending; must not
    // clobber the optimistic qualified selection.
    rerender(<StateChanger initial="soft" action={action} labels={labels} />);
    expect((screen.getByLabelText('Lead state') as HTMLSelectElement).value).toBe(
      'qualified',
    );

    resolveAction?.();
    await waitFor(() => {
      expect(action).toHaveBeenCalledTimes(1);
    });
  });
});
