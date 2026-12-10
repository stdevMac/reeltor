// @vitest-environment happy-dom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToastProvider, useToast } from '@/components/toast';

function FireButtons() {
  const toast = useToast();
  return (
    <>
      <button type="button" onClick={() => toast.success('Profile saved')}>
        fire-success
      </button>
      <button type="button" onClick={() => toast.error('Copy failed')}>
        fire-error
      </button>
      <button
        type="button"
        onClick={() => {
          toast.success('one');
          toast.success('two');
          toast.success('three');
          toast.success('four');
        }}
      >
        fire-four
      </button>
    </>
  );
}

function renderWithProvider() {
  return render(
    <ToastProvider dismissLabel="Dismiss">
      <FireButtons />
    </ToastProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('ToastProvider', () => {
  it('renders a fired success toast inside a polite live region', () => {
    renderWithProvider();
    fireEvent.click(screen.getByRole('button', { name: 'fire-success' }));
    const region = screen.getByRole('status');
    expect(region.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByText('Profile saved')).toBeTruthy();
  });

  it('renders errors in an assertive alert region', () => {
    renderWithProvider();
    fireEvent.click(screen.getByRole('button', { name: 'fire-error' }));
    const alert = screen.getByRole('alert');
    expect(alert.getAttribute('aria-live')).toBe('assertive');
    expect(alert.textContent).toContain('Copy failed');
    // Errors must not also sit in the polite status region.
    expect(screen.getByRole('status').textContent).not.toContain('Copy failed');
  });

  it('auto-dismisses after 5 seconds', () => {
    vi.useFakeTimers();
    renderWithProvider();
    fireEvent.click(screen.getByRole('button', { name: 'fire-success' }));
    expect(screen.getByText('Profile saved')).toBeTruthy();
    act(() => {
      vi.advanceTimersByTime(5100);
    });
    expect(screen.queryByText('Profile saved')).toBeNull();
  });

  it('pauses auto-dismiss while hovered and resumes after leave', () => {
    vi.useFakeTimers();
    renderWithProvider();
    fireEvent.click(screen.getByRole('button', { name: 'fire-success' }));
    const toastEl = screen.getByText('Profile saved').closest('[data-toast-id]')!;

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    fireEvent.mouseEnter(toastEl);
    act(() => {
      // Would have dismissed at 5s if not paused.
      vi.advanceTimersByTime(4000);
    });
    expect(screen.getByText('Profile saved')).toBeTruthy();

    fireEvent.mouseLeave(toastEl);
    act(() => {
      // Remaining ~2s of the original budget.
      vi.advanceTimersByTime(2100);
    });
    expect(screen.queryByText('Profile saved')).toBeNull();
  });

  it('pauses auto-dismiss while focused inside the toast', () => {
    vi.useFakeTimers();
    renderWithProvider();
    fireEvent.click(screen.getByRole('button', { name: 'fire-error' }));
    const dismiss = screen.getByRole('button', { name: 'Dismiss' });

    act(() => {
      vi.advanceTimersByTime(3000);
    });
    fireEvent.focus(dismiss);
    act(() => {
      vi.advanceTimersByTime(4000);
    });
    expect(screen.getByText('Copy failed')).toBeTruthy();

    fireEvent.blur(dismiss);
    act(() => {
      vi.advanceTimersByTime(2100);
    });
    expect(screen.queryByText('Copy failed')).toBeNull();
  });

  it('clears timers for toasts evicted past MAX_VISIBLE', () => {
    vi.useFakeTimers();
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    renderWithProvider();
    fireEvent.click(screen.getByRole('button', { name: 'fire-four' }));

    // Only the last 3 remain visible.
    expect(screen.queryByText('one')).toBeNull();
    expect(screen.getByText('two')).toBeTruthy();
    expect(screen.getByText('three')).toBeTruthy();
    expect(screen.getByText('four')).toBeTruthy();

    // Evicted toast "one" must not still fire a late dismiss (would be a no-op
    // setState on a missing id, but we still clear its timer for hygiene).
    expect(clearSpy).toHaveBeenCalled();
    clearSpy.mockRestore();
  });

  it('dismiss button removes the toast immediately', () => {
    renderWithProvider();
    fireEvent.click(screen.getByRole('button', { name: 'fire-success' }));
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(screen.queryByText('Profile saved')).toBeNull();
  });

  it('useToast is a safe no-op without a provider', () => {
    render(<FireButtons />);
    fireEvent.click(screen.getByRole('button', { name: 'fire-success' }));
    expect(screen.queryByText('Profile saved')).toBeNull();
  });
});
