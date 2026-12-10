// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const { inviteMemberAction, refresh } = vi.hoisted(() => ({
  inviteMemberAction: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('../_actions', () => ({ inviteMemberAction }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

import { InviteForm } from './invite-form';

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

describe('InviteForm', () => {
  it('shows an ABSOLUTE join link (origin-prefixed) after creating an invite', async () => {
    inviteMemberAction.mockResolvedValue({ ok: true, inviteToken: 'tok123' });
    render(<InviteForm locale="en" canManageManagers />);

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'agent@brokerage.com' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'invite.cta' }));

    await waitFor(() =>
      expect(inviteMemberAction).toHaveBeenCalledWith({
        email: 'agent@brokerage.com',
        role: 'agent',
      }),
    );

    // The link is pasted into WhatsApp/email, so a bare path is useless: it
    // must carry the origin. Assert against the runtime origin so the test is
    // environment-agnostic.
    const expected = `${window.location.origin}/en/app/team/join?token=tok123`;
    await waitFor(() => expect(screen.getByText(expected)).toBeTruthy());
    expect(window.location.origin).toMatch(/^https?:\/\//);
  });

  it('shows NO seat note when seat billing is off (default)', () => {
    render(<InviteForm locale="en" canManageManagers />);
    expect(screen.queryByTestId('invite-seat-note')).toBeNull();
  });

  it('shows the monthly seat note when seat billing is on WITH a price (default interval)', () => {
    render(<InviteForm locale="en" canManageManagers seatBillingOn seatPriceUsd={59} />);
    expect(screen.getByText('invite.seatNoteMonth')).toBeTruthy();
    expect(screen.queryByText('invite.seatNoteYear')).toBeNull();
    expect(screen.queryByText('invite.seatNoteNoAmount')).toBeNull();
  });

  it('shows the annual seat note for year interval (never monthly key)', () => {
    render(
      <InviteForm
        locale="en"
        canManageManagers
        seatBillingOn
        seatPriceUsd={99}
        interval="year"
      />,
    );
    expect(screen.getByText('invite.seatNoteYear')).toBeTruthy();
    expect(screen.queryByText('invite.seatNoteMonth')).toBeNull();
    // Mock returns the key itself; annual must not select the month key.
    const note = screen.getByTestId('invite-seat-note').textContent ?? '';
    expect(note).not.toMatch(/seatNoteMonth|\/mo|per month/i);
  });

  it('FIX 8: shows the NO-AMOUNT seat note when seat billing is on but price is unset', () => {
    // Seat billing enabled with NEXT_PUBLIC_SEAT_PRICE_USD unset: the manager
    // must still be warned that accepting adds a billed seat.
    render(<InviteForm locale="en" canManageManagers seatBillingOn seatPriceUsd={null} />);
    expect(screen.getByText('invite.seatNoteNoAmount')).toBeTruthy();
    expect(screen.queryByText('invite.seatNoteMonth')).toBeNull();
    expect(screen.queryByText('invite.seatNoteYear')).toBeNull();
  });
});

describe('localized seat note keys — annual never uses monthly copy', () => {
  const locales = ['en', 'es-AR', 'pt-BR'] as const;
  const msgRoot = resolve(
    import.meta.dirname,
    '../../../../../../../../packages/i18n/src/messages',
  );

  for (const locale of locales) {
    it(`${locale}: seatNoteYear / perSeatYear never contain /mo or per month`, () => {
      const raw = JSON.parse(
        readFileSync(resolve(msgRoot, `${locale}.json`), 'utf8'),
      ) as {
        team: {
          seats: { perSeatMonth: string; perSeatYear: string };
          invite: { seatNoteMonth: string; seatNoteYear: string };
        };
      };
      const yearSeat = raw.team.seats.perSeatYear;
      const yearNote = raw.team.invite.seatNoteYear;
      // Annual keys must not reuse monthly cadence markers.
      expect(yearSeat).not.toMatch(/\/mo|per month|\/mês|por mês|\/mes|por mes/i);
      expect(yearNote).not.toMatch(/\/mo|per month|\/mês|por mês|\/mes|por mes/i);
      // And they must exist (not fall back to monthly-only keys).
      expect(yearSeat.length).toBeGreaterThan(0);
      expect(yearNote.length).toBeGreaterThan(0);
      expect(raw.team.seats.perSeatMonth.length).toBeGreaterThan(0);
      expect(raw.team.invite.seatNoteMonth.length).toBeGreaterThan(0);
    });
  }
});
