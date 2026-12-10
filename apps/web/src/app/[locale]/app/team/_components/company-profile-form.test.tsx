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

const { updateOrgProfileAction, refresh, toastError } = vi.hoisted(() => ({
  updateOrgProfileAction: vi.fn(),
  refresh: vi.fn(),
  toastError: vi.fn(),
}));

vi.mock('../_actions', () => ({ updateOrgProfileAction }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: toastError, success: vi.fn() }),
}));
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

import { CompanyProfileForm } from './company-profile-form';

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

const EMOJI = '🎯';

describe('CompanyProfileForm', () => {
  it('uses a 160 UTF-16 ceiling, not maxLength=80 code-point mis-measure', () => {
    render(
      <CompanyProfileForm initialName="Team" initialBrandName="Brand" />,
    );
    expect(
      screen.getByRole('textbox', { name: 'companyProfile.nameLabel' }).getAttribute('maxLength'),
    ).toBe(String(ORG_NAME_UTF16_CEILING));
    expect(
      screen
        .getByRole('textbox', { name: /companyProfile\.brandLabel/ })
        .getAttribute('maxLength'),
    ).toBe(String(ORG_NAME_UTF16_CEILING));
    // Must not use UTF-16 maxLength=80 (would reject valid 80-code-point emoji).
    expect(
      screen.getByRole('textbox', { name: 'companyProfile.nameLabel' }).getAttribute('maxLength'),
    ).not.toBe('80');
  });

  it('blocks submit when brand is a single non-empty character', async () => {
    render(
      <CompanyProfileForm initialName="Valid Team" initialBrandName="" />,
    );
    fireEvent.change(screen.getByRole('textbox', { name: /companyProfile\.brandLabel/ }), {
      target: { value: 'X' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'companyProfile.save' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('errors.name_too_short'),
    );
    expect(updateOrgProfileAction).not.toHaveBeenCalled();
  });

  it('accepts 79 ASCII + emoji (80 code points) even when UTF-16 length > 80', async () => {
    updateOrgProfileAction.mockResolvedValue({ ok: true });
    const at80 = 'A'.repeat(79) + EMOJI;
    expect(at80.length).toBeGreaterThan(80);

    render(
      <CompanyProfileForm initialName="Valid Team" initialBrandName="" />,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'companyProfile.nameLabel' }), {
      target: { value: at80 },
    });
    fireEvent.change(screen.getByRole('textbox', { name: /companyProfile\.brandLabel/ }), {
      target: { value: at80 },
    });
    fireEvent.click(screen.getByRole('button', { name: 'companyProfile.save' }));
    await waitFor(() =>
      expect(updateOrgProfileAction).toHaveBeenCalledWith({
        name: at80,
        brandName: at80,
      }),
    );
    expect(toastError).not.toHaveBeenCalled();
  });

  it('rejects paste of 81 astral-boundary code points on submit', async () => {
    const at81 = 'A'.repeat(79) + EMOJI + 'B';
    expect([...at81].length).toBe(81);

    render(
      <CompanyProfileForm initialName="Valid Team" initialBrandName="" />,
    );
    const nameInput = screen.getByRole('textbox', {
      name: 'companyProfile.nameLabel',
    });
    // Simulate browser paste → controlled input update (userEvent-style path).
    fireEvent.paste(nameInput, {
      clipboardData: { getData: () => at81 },
    });
    fireEvent.change(nameInput, { target: { value: at81 } });
    fireEvent.click(screen.getByRole('button', { name: 'companyProfile.save' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('errors.name_too_long'),
    );
    expect(updateOrgProfileAction).not.toHaveBeenCalled();
  });

  it('rejects format controls (ZWSP) on submit', async () => {
    render(
      <CompanyProfileForm initialName="Valid Team" initialBrandName="" />,
    );
    fireEvent.change(screen.getByRole('textbox', { name: 'companyProfile.nameLabel' }), {
      target: { value: 'A\u200BB' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'companyProfile.save' }));
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith('errors.name_invalid'),
    );
    expect(updateOrgProfileAction).not.toHaveBeenCalled();
  });
});
