// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CopyLink } from './copy-link';

const originalClipboard = navigator.clipboard;
const originalExecCommand = document.execCommand;

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: undefined,
  });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: originalClipboard,
  });
  document.execCommand = originalExecCommand;
});

describe('CopyLink', () => {
  it('falls back to a temporary textarea and still confirms the copy', async () => {
    const execCommand = vi.fn(() => true);
    document.execCommand = execCommand as unknown as typeof document.execCommand;

    render(<CopyLink value="https://example.test/ref" copyLabel="Copy link" copiedLabel="Copied" />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();
    });
    expect(execCommand).toHaveBeenCalledWith('copy');
    expect(document.querySelector('textarea')).toBeNull();
  });

  it('clears the previous copied timer on re-click and on unmount', async () => {
    // Fake timers + shouldAdvanceTime so waitFor/promises still resolve.
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const clearSpy = vi.spyOn(globalThis, 'clearTimeout');
    const execCommand = vi.fn(() => true);
    document.execCommand = execCommand as unknown as typeof document.execCommand;

    const { unmount } = render(
      <CopyLink value="https://example.test/ref" copyLabel="Copy link" copiedLabel="Copied" />,
    );

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));
    });
    expect(await screen.findByRole('button', { name: 'Copied' })).toBeTruthy();

    // Re-click while "Copied" is showing: previous 1500ms timer is cleared so
    // a stale timer cannot flip the label early.
    clearSpy.mockClear();
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copied' }));
    });
    expect(clearSpy).toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy();

    // Unmount clears any pending timer (no leaked callback after teardown).
    clearSpy.mockClear();
    unmount();
    expect(clearSpy).toHaveBeenCalled();
  });
});
