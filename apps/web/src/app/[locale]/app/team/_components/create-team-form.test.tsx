// @vitest-environment happy-dom
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ORG_NAME_UTF16_CEILING } from '@reeltor/db/org-name';

const { createTeamAction, toastError, routerReplace, routerRefresh } = vi.hoisted(() => ({
  createTeamAction: vi.fn(),
  toastError: vi.fn(),
  routerReplace: vi.fn(),
  routerRefresh: vi.fn(),
}));

vi.mock('../_actions', () => ({ createTeamAction }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh: routerRefresh, push: vi.fn(), replace: routerReplace }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn() }),
}));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

import { CreateTeamForm } from './create-team-form';

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

const EMOJI = '🎯';

describe('CreateTeamForm', () => {
  it('uses a 160 UTF-16 ceiling, not maxLength=80', () => {
    render(<CreateTeamForm />);
    expect(
      screen.getByRole('textbox', { name: 'create.nameLabel' }).getAttribute('maxLength'),
    ).toBe(String(ORG_NAME_UTF16_CEILING));
    expect(
      screen.getByRole('textbox', { name: 'create.nameLabel' }).getAttribute('maxLength'),
    ).not.toBe('80');
  });

  it('accepts 80 code points with emoji via input and submit', async () => {
    createTeamAction.mockResolvedValue({ ok: true });
    const at80 = 'A'.repeat(79) + EMOJI;
    render(<CreateTeamForm />);
    const input = screen.getByRole('textbox', { name: 'create.nameLabel' });
    fireEvent.input(input, { target: { value: at80 } });
    fireEvent.change(input, { target: { value: at80 } });
    fireEvent.click(screen.getByRole('button', { name: 'create.cta' }));
    await waitFor(() =>
      expect(createTeamAction).toHaveBeenCalledWith({ name: at80 }),
    );
    expect(toastError).not.toHaveBeenCalled();
    expect(routerReplace).toHaveBeenCalledWith('/app/team?created=1');
    expect(routerRefresh).toHaveBeenCalled();
  });

  it('rejects paste of 81 code points on submit', async () => {
    const at81 = 'A'.repeat(79) + EMOJI + 'B';
    render(<CreateTeamForm />);
    const input = screen.getByRole('textbox', { name: 'create.nameLabel' });
    fireEvent.paste(input, {
      clipboardData: { getData: () => at81 },
    });
    fireEvent.change(input, { target: { value: at81 } });
    fireEvent.click(screen.getByRole('button', { name: 'create.cta' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('errors.name_too_long'),
    );
    expect(createTeamAction).not.toHaveBeenCalled();
  });

  it('rejects NUL / format spoof input on submit', async () => {
    render(<CreateTeamForm />);
    const input = screen.getByRole('textbox', { name: 'create.nameLabel' });
    fireEvent.change(input, { target: { value: 'A\u0000B' } });
    fireEvent.click(screen.getByRole('button', { name: 'create.cta' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('errors.name_invalid'),
    );
    expect(createTeamAction).not.toHaveBeenCalled();
  });

  it('blocks invisible-only joiners/selectors but submits Persian ContextJ', async () => {
    render(<CreateTeamForm />);
    const input = screen.getByRole('textbox', { name: 'create.nameLabel' });
    for (const invalid of ['\u200D\u200D', '\uFE0F\uFE0F']) {
      fireEvent.change(input, { target: { value: invalid } });
      fireEvent.click(screen.getByRole('button', { name: 'create.cta' }));
      await waitFor(() =>
        expect(toastError).toHaveBeenCalledWith('errors.name_invalid'),
      );
      expect(createTeamAction).not.toHaveBeenCalled();
      toastError.mockClear();
    }

    createTeamAction.mockResolvedValue({ ok: true });
    const persian = 'می\u200Cرود';
    fireEvent.change(input, { target: { value: persian } });
    fireEvent.click(screen.getByRole('button', { name: 'create.cta' }));
    await waitFor(() =>
      expect(createTeamAction).toHaveBeenCalledWith({ name: persian }),
    );
  });
});
