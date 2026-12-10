// @vitest-environment happy-dom
import { createRef, type RefObject } from 'react';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buttonInDialog,
  installDialogStubs,
  pressEscape,
  restoreDialogStubs,
} from './dialog-test-utils';

const { removeMemberAction, refresh, toastError } = vi.hoisted(() => ({
  removeMemberAction: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../_actions', () => ({ removeMemberAction }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn() }),
}));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, vars?: Record<string, unknown>) => {
    const table: Record<string, string> = {
      'remove.title': `Remove ${String(vars?.name ?? 'member')}?`,
      'remove.body':
        'They lose access to the team workspace. Choose who should receive all Team work currently assigned to them.',
      'remove.reassignLabel': 'Reassign their work to',
      'remove.reassignNone': 'No reassignment (only if they have no Team work)',
      'remove.cancel': 'Cancel',
      'remove.confirm': 'Remove member',
      'members.saving': 'Saving…',
    };
    return table[key] ?? key;
  },
}));

import { RemoveMemberDialog } from './remove-member-dialog';

function renderDialog(successFocusRef?: RefObject<HTMLElement | null>) {
  return render(
    <RemoveMemberDialog
      userId="u-bob"
      name="Bob Agent"
      reassignTargets={[{ userId: 'u-alice', name: 'Alice Manager' }]}
      triggerLabel="Remove"
      successFocusRef={successFocusRef}
    />,
  );
}

afterEach(() => {
  cleanup();
  restoreDialogStubs();
});
beforeEach(() => {
  vi.clearAllMocks();
  installDialogStubs();
});

describe('RemoveMemberDialog a11y (A11Y-01)', () => {
  it('exposes a stable accessible name, description, and aria-modal when open', async () => {
    renderDialog();
    const trigger = screen.getByRole('button', { name: /remove/i });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: /remove bob agent/i });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();

    const labelledBy = dialog.getAttribute('aria-labelledby')!;
    const describedBy = dialog.getAttribute('aria-describedby')!;
    expect(document.getElementById(labelledBy)?.textContent).toMatch(/Remove Bob Agent/i);
    expect(document.getElementById(describedBy)?.textContent).toMatch(/lose access/i);
  });

  it('closes on Escape and restores focus to the trigger', () => {
    renderDialog();
    const trigger = screen.getByRole('button', { name: /remove/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: /remove bob agent/i });
    pressEscape(dialog);

    expect(screen.queryByRole('dialog', { name: /remove bob agent/i })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('restores focus to the trigger when cancelled via the Cancel button', () => {
    renderDialog();
    const trigger = screen.getByRole('button', { name: /remove/i });
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

    expect(screen.queryByRole('dialog', { name: /remove bob agent/i })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('restores focus to the trigger after a successful remove', async () => {
    removeMemberAction.mockResolvedValue({ ok: true });
    renderDialog();
    const trigger = screen.getByRole('button', { name: /remove/i });
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('button', { name: /^remove member$/i }));

    await waitFor(() => {
      expect(removeMemberAction).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /remove bob agent/i })).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
    expect(refresh).toHaveBeenCalled();
  });

  it('restores focus to successFocusRef after successful remove when provided', async () => {
    removeMemberAction.mockResolvedValue({ ok: true });
    const successFocusRef = createRef<HTMLButtonElement>();
    render(
      <div>
        <button ref={successFocusRef} type="button">
          Members region
        </button>
        <RemoveMemberDialog
          userId="u-bob"
          name="Bob Agent"
          reassignTargets={[{ userId: 'u-alice', name: 'Alice Manager' }]}
          triggerLabel="Remove"
          successFocusRef={successFocusRef}
        />
      </div>,
    );
    const trigger = screen.getByRole('button', { name: /^remove$/i });
    trigger.focus();
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('button', { name: /^remove member$/i }));

    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /remove bob agent/i })).toBeNull();
    });
    expect(document.activeElement).toBe(successFocusRef.current);
    expect(document.activeElement).not.toBe(trigger);
  });

  it('keeps the dialog open on error and returns focus to the confirm button', async () => {
    let resolveAction: (value: { ok: false; error: string }) => void = () => undefined;
    removeMemberAction.mockImplementation(
      () =>
        new Promise<{ ok: false; error: string }>((resolve) => {
          resolveAction = resolve;
        }),
    );
    renderDialog();
    const trigger = screen.getByRole('button', { name: /remove/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: /remove bob agent/i });
    const confirm = buttonInDialog(dialog, /^remove member$/i);
    fireEvent.click(confirm);
    await waitFor(() => expect(removeMemberAction).toHaveBeenCalled());

    // Force focus away while pending (disabled confirm rejects focus).
    document.body.focus();
    expect(document.activeElement).not.toBe(confirm);

    resolveAction({ ok: false, error: 'forbidden' });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
    expect(screen.getByRole('dialog', { name: /remove bob agent/i })).toBe(dialog);
    // Confirm itself must regain focus — not merely "somewhere in the dialog".
    await waitFor(() => {
      expect(document.activeElement).toBe(confirm);
    });
    expect(document.activeElement).not.toBe(trigger);
  });

  it('blocks Escape while the remove action is pending', async () => {
    let resolveAction: (value: { ok: true }) => void = () => undefined;
    removeMemberAction.mockImplementation(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          resolveAction = resolve;
        }),
    );
    renderDialog();
    fireEvent.click(screen.getByRole('button', { name: /remove/i }));

    fireEvent.click(screen.getByRole('button', { name: /^remove member$/i }));
    await waitFor(() => expect(removeMemberAction).toHaveBeenCalled());

    const dialog = screen.getByRole('dialog', { name: /remove bob agent/i });
    pressEscape(dialog);
    expect(screen.getByRole('dialog', { name: /remove bob agent/i })).toBeTruthy();

    resolveAction({ ok: true });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /remove bob agent/i })).toBeNull();
    });
  });

  it('does not refocus confirm after close when an error was pending', async () => {
    let resolveAction: (value: { ok: false; error: string }) => void = () => undefined;
    removeMemberAction.mockImplementation(
      () =>
        new Promise<{ ok: false; error: string }>((resolve) => {
          resolveAction = resolve;
        }),
    );
    renderDialog();
    const trigger = screen.getByRole('button', { name: /remove/i });
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('button', { name: /^remove member$/i }));
    await waitFor(() => expect(removeMemberAction).toHaveBeenCalled());

    resolveAction({ ok: false, error: 'forbidden' });
    await waitFor(() => expect(toastError).toHaveBeenCalled());

    const dialog = screen.getByRole('dialog', { name: /remove bob agent/i });
    pressEscape(dialog);
    expect(screen.queryByRole('dialog', { name: /remove bob agent/i })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });
});
