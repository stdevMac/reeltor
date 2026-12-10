// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buttonInDialog,
  installDialogStubs,
  pressEscape,
  restoreDialogStubs,
} from './dialog-test-utils';

const { leaveTeamAction, refresh, push, toastError } = vi.hoisted(() => ({
  leaveTeamAction: vi.fn(),
  refresh: vi.fn(),
  push: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../_actions', () => ({ leaveTeamAction }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh, push }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn() }),
}));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => {
    const table: Record<string, string> = {
      'leave.cta': 'Leave team',
      'leave.title': 'Leave this team?',
      'leave.body':
        'You lose access to the team workspace and its shared credit pool. Team work assigned to you transfers to the team owner.',
      'leave.confirm': 'Leave team',
      'leave.cancel': 'Cancel',
      'leave.leaving': 'Leaving...',
    };
    return table[key] ?? key;
  },
}));

import { LeaveTeamButton } from './leave-team-button';

afterEach(() => {
  cleanup();
  restoreDialogStubs();
});
beforeEach(() => {
  vi.clearAllMocks();
  installDialogStubs();
});

describe('LeaveTeamButton a11y (A11Y-01)', () => {
  it('exposes a stable accessible name, description, and aria-modal when open', () => {
    render(<LeaveTeamButton />);
    const trigger = screen.getByRole('button', { name: /^leave team$/i });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: /leave this team/i });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.getAttribute('aria-labelledby')).toBeTruthy();
    expect(dialog.getAttribute('aria-describedby')).toBeTruthy();

    const labelledBy = dialog.getAttribute('aria-labelledby')!;
    const describedBy = dialog.getAttribute('aria-describedby')!;
    expect(document.getElementById(labelledBy)?.textContent).toMatch(/Leave this team/i);
    expect(document.getElementById(describedBy)?.textContent).toMatch(/lose access/i);
  });

  it('closes on Escape and restores focus to the trigger', () => {
    render(<LeaveTeamButton />);
    const trigger = screen.getByRole('button', { name: /^leave team$/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: /leave this team/i });
    pressEscape(dialog);

    expect(screen.queryByRole('dialog', { name: /leave this team/i })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('restores focus to the trigger when cancelled via the Cancel button', () => {
    render(<LeaveTeamButton />);
    const trigger = screen.getByRole('button', { name: /^leave team$/i });
    trigger.focus();
    fireEvent.click(trigger);

    fireEvent.click(screen.getByRole('button', { name: /cancel/i }));

    expect(screen.queryByRole('dialog', { name: /leave this team/i })).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('restores focus to the trigger after a successful leave before routing away', async () => {
    leaveTeamAction.mockResolvedValue({ ok: true });
    render(<LeaveTeamButton />);
    const trigger = screen.getByRole('button', { name: /^leave team$/i });
    trigger.focus();
    fireEvent.click(trigger);

    // Confirm is the destructive action inside the dialog (same label as CTA).
    const dialog = screen.getByRole('dialog', { name: /leave this team/i });
    const confirm = buttonInDialog(dialog, /^leave team$/i);
    fireEvent.click(confirm);

    await waitFor(() => {
      expect(leaveTeamAction).toHaveBeenCalled();
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /leave this team/i })).toBeNull();
    });
    expect(document.activeElement).toBe(trigger);
    expect(push).toHaveBeenCalledWith('/app');
    expect(refresh).toHaveBeenCalled();
  });

  it('keeps the dialog open on error and returns focus to the confirm button', async () => {
    let resolveAction: (value: { ok: false; error: string }) => void = () => undefined;
    leaveTeamAction.mockImplementation(
      () =>
        new Promise<{ ok: false; error: string }>((resolve) => {
          resolveAction = resolve;
        }),
    );
    render(<LeaveTeamButton />);
    const trigger = screen.getByRole('button', { name: /^leave team$/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: /leave this team/i });
    const confirm = buttonInDialog(dialog, /^leave team$/i);
    fireEvent.click(confirm);
    await waitFor(() => expect(leaveTeamAction).toHaveBeenCalled());

    // Force focus away while pending (disabled confirm rejects focus).
    document.body.focus();
    expect(document.activeElement).not.toBe(confirm);

    resolveAction({ ok: false, error: 'last_owner' });

    await waitFor(() => {
      expect(toastError).toHaveBeenCalled();
    });
    expect(screen.getByRole('dialog', { name: /leave this team/i })).toBe(dialog);
    // Confirm itself must regain focus — not merely "somewhere in the dialog".
    await waitFor(() => {
      expect(document.activeElement).toBe(confirm);
    });
    expect(document.activeElement).not.toBe(trigger);
  });

  it('blocks Escape while the leave action is pending', async () => {
    let resolveAction: (value: { ok: true }) => void = () => undefined;
    leaveTeamAction.mockImplementation(
      () =>
        new Promise<{ ok: true }>((resolve) => {
          resolveAction = resolve;
        }),
    );
    render(<LeaveTeamButton />);
    fireEvent.click(screen.getByRole('button', { name: /^leave team$/i }));

    const dialog = screen.getByRole('dialog', { name: /leave this team/i });
    fireEvent.click(buttonInDialog(dialog, /^leave team$/i));
    await waitFor(() => expect(leaveTeamAction).toHaveBeenCalled());

    pressEscape(dialog);
    expect(screen.getByRole('dialog', { name: /leave this team/i })).toBeTruthy();

    resolveAction({ ok: true });
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: /leave this team/i })).toBeNull();
    });
  });

  it('does not refocus confirm after close when an error was in flight', async () => {
    let resolveAction: (value: { ok: false; error: string }) => void = () => undefined;
    leaveTeamAction.mockImplementation(
      () =>
        new Promise<{ ok: false; error: string }>((resolve) => {
          resolveAction = resolve;
        }),
    );
    render(<LeaveTeamButton />);
    const trigger = screen.getByRole('button', { name: /^leave team$/i });
    trigger.focus();
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: /leave this team/i });
    fireEvent.click(buttonInDialog(dialog, /^leave team$/i));
    await waitFor(() => expect(leaveTeamAction).toHaveBeenCalled());

    // Close while still pending so cancel is disabled... actually cancel is
    // disabled while pending. Use Escape after we resolve error then cancel
    // quickly is different. Resolve error first, then Escape before effect.
    resolveAction({ ok: false, error: 'last_owner' });
    await waitFor(() => expect(toastError).toHaveBeenCalled());

    // Close via Escape; refocus must not pull focus back into the closed dialog.
    pressEscape(dialog);
    expect(screen.queryByRole('dialog', { name: /leave this team/i })).toBeNull();
    expect(document.activeElement).toBe(trigger);

    // Allow any deferred effects to run.
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger);
    });
  });
});
