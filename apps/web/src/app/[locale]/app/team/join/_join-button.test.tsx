// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };

const { acceptInviteAction, push, refresh, toastError, toastSuccess } = vi.hoisted(
  () => ({
    acceptInviteAction: vi.fn(),
    push: vi.fn(),
    refresh: vi.fn(),
    toastError: vi.fn(),
    toastSuccess: vi.fn(),
  }),
);

vi.mock('../_actions', () => ({ acceptInviteAction }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push, refresh }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: toastError, success: toastSuccess }),
}));

/** Resolve nested team.* keys to real en catalog strings (invitee-facing semantics). */
function teamT(key: string): string {
  const parts = key.split('.');
  let cur: unknown = enMessages.team;
  for (const part of parts) {
    if (cur == null || typeof cur !== 'object') return key;
    cur = (cur as Record<string, unknown>)[part];
  }
  return typeof cur === 'string' ? cur : key;
}

vi.mock('next-intl', () => ({
  useTranslations: () => teamT,
}));

import { JoinButton } from './_join-button';

const BASE = {
  joining: 'Joining...',
  success: 'You joined the team.',
  mismatchTitle: 'This invite is for a different email',
  mismatchBody: 'Sign in with the invited email, then open the link again.',
};

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

describe('JoinButton', () => {
  it.each([
    ['manager', 'Manager', 'Accept as Manager'],
    ['agent', 'Agent', 'Accept as Agent'],
    ['viewer', 'Viewer', 'Accept as Viewer'],
  ] as const)(
    'exposes a role-specific accept CTA for %s before acceptance',
    (role, roleLabel, accept) => {
      render(
        <JoinButton
          token="tok"
          accept={accept}
          role={role}
          roleLabel={roleLabel}
          seatImpact="Accepting adds a billed member seat at US$ 12/mo."
          {...BASE}
        />,
      );
      const button = screen.getByRole('button', { name: accept });
      expect(button).toBeTruthy();
      // Accessible name includes the role; description carries seat impact so
      // screen readers hear billing impact before the click commits.
      expect(button.getAttribute('aria-label') ?? button.textContent).toMatch(
        new RegExp(roleLabel, 'i'),
      );
      expect(button.getAttribute('aria-describedby')).toBeTruthy();
      const descId = button.getAttribute('aria-describedby')!;
      expect(document.getElementById(descId)?.textContent).toMatch(
        /billed member seat/i,
      );
      // Role token kept for tests / analytics hooks.
      expect(button.getAttribute('data-role')).toBe(role);
    },
  );

  it('accepts, navigates to the app, and refreshes on success', async () => {
    acceptInviteAction.mockResolvedValue({ ok: true });
    render(
      <JoinButton
        token="tok"
        accept="Accept as Agent"
        roleLabel="Agent"
        role="agent"
        seatImpact="Accepting adds a billed member seat."
        {...BASE}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Accept as Agent/i }));
    await waitFor(() =>
      expect(acceptInviteAction).toHaveBeenCalledWith({ token: 'tok' }),
    );
    await waitFor(() => expect(push).toHaveBeenCalledWith('/app'));
    // RSC tree must revalidate so nav/workspace reflect the new membership.
    expect(refresh).toHaveBeenCalled();
    expect(toastSuccess).toHaveBeenCalledWith('You joined the team.');
  });

  it('replaces the button with the dedicated mismatch title/body on invitation_email_mismatch', async () => {
    acceptInviteAction.mockResolvedValue({
      ok: false,
      error: 'invitation_email_mismatch',
    });
    render(
      <JoinButton
        token="tok"
        accept="Accept as Manager"
        roleLabel="Manager"
        role="manager"
        seatImpact="Accepting adds a billed member seat."
        {...BASE}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Accept as Manager/i }));

    await waitFor(() => expect(screen.getByTestId('join-mismatch')).toBeTruthy());
    expect(screen.getByText(BASE.mismatchTitle)).toBeTruthy();
    expect(screen.getByText(BASE.mismatchBody)).toBeTruthy();
    // Persistent explanation, not a vanishing toast, and no retry button.
    expect(toastError).not.toHaveBeenCalled();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('keeps the toast path for other failures (e.g. expired)', async () => {
    acceptInviteAction.mockResolvedValue({ ok: false, error: 'invitation_expired' });
    render(
      <JoinButton
        token="tok"
        accept="Accept as Viewer"
        roleLabel="Viewer"
        role="viewer"
        seatImpact="Accepting adds a billed member seat."
        {...BASE}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Accept as Viewer/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());
    expect(screen.queryByTestId('join-mismatch')).toBeNull();
  });

  it('treats seat_limit_reached as an authoritative post-render race (toast, no nav)', async () => {
    // Page may have projected headroom at render time; another accept can fill
    // the last seat before this click. Atomic accept remains final authority.
    acceptInviteAction.mockResolvedValue({
      ok: false,
      error: 'seat_limit_reached',
    });
    render(
      <JoinButton
        token="tok"
        accept="Accept as Agent"
        roleLabel="Agent"
        role="agent"
        seatImpact="Accepting adds a billed member seat at US$ 12/mo."
        {...BASE}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: /Accept as Agent/i }));
    await waitFor(() => expect(toastError).toHaveBeenCalled());

    // Invitee-facing capacity guidance (contact owner) — never the owner-facing
    // errors.seat_limit_reached ("Your plan… Upgrade or remove a member").
    const toastMsg = String(toastError.mock.calls[0]?.[0] ?? '');
    const inviteeCopy = enMessages.team.join.unavailableFull;
    const ownerCopy = enMessages.team.errors.seat_limit_reached;
    expect(toastMsg).toBe(inviteeCopy);
    expect(toastMsg.toLowerCase()).toMatch(/contact.*owner|team owner/);
    expect(toastMsg.toLowerCase()).not.toMatch(/your plan/);
    expect(toastMsg.toLowerCase()).not.toMatch(/upgrade or remove/);
    expect(toastMsg).not.toBe(ownerCopy);
    expect(ownerCopy.toLowerCase()).toMatch(/your plan|upgrade|remove/);

    expect(push).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
    // Button remains so the visitor can retry after a seat frees up.
    expect(screen.getByRole('button', { name: /Accept as Agent/i })).toBeTruthy();
  });
});
