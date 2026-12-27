// @vitest-environment happy-dom

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { Component, type ReactElement, type ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NextIntlClientProvider } from 'next-intl';
import { getRedirectError } from 'next/dist/client/components/redirect';
import { RedirectType } from 'next/dist/client/components/redirect-error';
import { ToastProvider } from '@/components/toast';
import { ConfirmButton } from '@/components/confirm-button';

const labels = {
  trigger: 'Delete',
  confirmMessage: 'Are you sure?',
  confirm: 'Yes, delete',
  cancel: 'Cancel',
};

const commonMessages = {
  common: {
    actionFailed: 'Something went wrong. Try again.',
  },
};

function renderConfirm(ui: ReactElement) {
  return render(
    <NextIntlClientProvider locale="en" messages={commonMessages}>
      <ToastProvider dismissLabel="Dismiss">{ui}</ToastProvider>
    </NextIntlClientProvider>,
  );
}

afterEach(() => {
  cleanup();
});

describe('ConfirmButton', () => {
  it('requires a second click to run the action', () => {
    const onConfirm = vi.fn();

    renderConfirm(
      <ConfirmButton labels={labels} onConfirm={onConfirm} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByText('Are you sure?')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('toasts common.actionFailed when onConfirm rejects', async () => {
    const onConfirm = vi.fn(async () => {
      throw new Error('server action failed');
    });

    renderConfirm(
      <ConfirmButton labels={labels} onConfirm={onConfirm} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));

    await waitFor(() => {
      expect(screen.getByText('Something went wrong. Try again.')).toBeTruthy();
    });
  });

  it('prefers errorLabel over the common fallback', async () => {
    const onConfirm = vi.fn(async () => {
      throw new Error('boom');
    });

    renderConfirm(
      <ConfirmButton
        labels={labels}
        errorLabel="Could not delete the lead."
        onConfirm={onConfirm}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));

    await waitFor(() => {
      expect(screen.getByText('Could not delete the lead.')).toBeTruthy();
    });
    expect(screen.queryByText('Something went wrong. Try again.')).toBeNull();
  });

  it('holds the trigger disabled while onConfirm is in flight', async () => {
    let resolveConfirm!: () => void;
    const onConfirm = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveConfirm = resolve;
        }),
    );

    renderConfirm(
      <ConfirmButton labels={labels} onConfirm={onConfirm} />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));

    // After confirm, the two-step UI collapses back to the trigger, which
    // stays disabled for the duration of the async onConfirm.
    await waitFor(() => {
      const trigger = screen.getByRole('button', {
        name: 'Delete',
      }) as HTMLButtonElement;
      expect(trigger.disabled).toBe(true);
    });

    await act(async () => {
      resolveConfirm();
    });

    await waitFor(() => {
      const trigger = screen.getByRole('button', {
        name: 'Delete',
      }) as HTMLButtonElement;
      expect(trigger.disabled).toBe(false);
    });
  });

  it('uses ariaLabel as the trigger accessible name', () => {
    renderConfirm(
      <ConfirmButton
        labels={labels}
        ariaLabel="Delete this photo"
        onConfirm={vi.fn()}
      />,
    );

    expect(
      screen.getByRole('button', { name: 'Delete this photo' }),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });

  it('does not report a failure when the action redirects', async () => {
    const swallow = (event: PromiseRejectionEvent | ErrorEvent) => event.preventDefault();
    window.addEventListener('error', swallow);
    const redirectError = getRedirectError('/en/app/leads', RedirectType.push);
    class Boundary extends Component<{ children: ReactNode }, { err: unknown }> {
      state = { err: null as unknown };
      static getDerivedStateFromError(err: unknown) {
        return { err };
      }
      render() {
        return this.state.err === redirectError ? 'redirected' : this.props.children;
      }
    }
    try {
      renderConfirm(
        <Boundary>
          <ConfirmButton
            labels={labels}
            onConfirm={async () => {
              throw redirectError;
            }}
          />
        </Boundary>,
      );
      fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
      fireEvent.click(screen.getByRole('button', { name: 'Yes, delete' }));
      await waitFor(() => expect(screen.getByText('redirected')).toBeTruthy());
      expect(screen.queryByText('Something went wrong. Try again.')).toBeNull();
    } finally {
      window.removeEventListener('error', swallow);
    }
  });
});
