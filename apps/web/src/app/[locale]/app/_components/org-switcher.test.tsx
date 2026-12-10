// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { switchActiveOrgAction, refresh } = vi.hoisted(() => ({
  switchActiveOrgAction: vi.fn(),
  refresh: vi.fn(),
}));

vi.mock('../team/_actions', () => ({ switchActiveOrgAction }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh, push: vi.fn() }),
}));

import { OrgSwitcher } from './org-switcher';

const OPTS = [
  { id: 'o1', name: 'Palermo Realty' },
  { id: 'o2', name: 'Recoleta Group' },
];

afterEach(cleanup);
beforeEach(() => vi.clearAllMocks());

describe('OrgSwitcher', () => {
  it('offers the Personal option to a member (showPersonal=true)', () => {
    render(
      <OrgSwitcher
        current="o1"
        options={OPTS}
        showPersonal
        personalLabel="Personal workspace"
        ariaLabel="Switch workspace"
        errorLabel="err"
      />,
    );
    const select = screen.getByLabelText('Switch workspace') as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toContain('__personal__');
    expect(values).toContain('o1');
    expect(values).toContain('o2');
    expect(select.value).toBe('o1');
  });

  it('pins an owner to their team (no Personal option)', () => {
    render(
      <OrgSwitcher
        current="o1"
        options={[OPTS[0]!]}
        showPersonal={false}
        personalLabel="Personal workspace"
        ariaLabel="Switch workspace"
        errorLabel="err"
      />,
    );
    const select = screen.getByLabelText('Switch workspace') as HTMLSelectElement;
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).not.toContain('__personal__');
    expect(values).toEqual(['o1']);
  });

  it('calls switchActiveOrgAction with the chosen org and refreshes on success', async () => {
    switchActiveOrgAction.mockResolvedValue({ ok: true });
    render(
      <OrgSwitcher
        current="o1"
        options={OPTS}
        showPersonal
        personalLabel="Personal workspace"
        ariaLabel="Switch workspace"
        errorLabel="err"
      />,
    );
    fireEvent.change(screen.getByLabelText('Switch workspace'), {
      target: { value: 'o2' },
    });
    await waitFor(() =>
      expect(switchActiveOrgAction).toHaveBeenCalledWith({ orgId: 'o2' }),
    );
    await waitFor(() => expect(refresh).toHaveBeenCalled());
  });

  it('maps the Personal choice to a null org id', async () => {
    switchActiveOrgAction.mockResolvedValue({ ok: true });
    render(
      <OrgSwitcher
        current="o1"
        options={OPTS}
        showPersonal
        personalLabel="Personal workspace"
        ariaLabel="Switch workspace"
        errorLabel="err"
      />,
    );
    fireEvent.change(screen.getByLabelText('Switch workspace'), {
      target: { value: '__personal__' },
    });
    await waitFor(() =>
      expect(switchActiveOrgAction).toHaveBeenCalledWith({ orgId: null }),
    );
  });
});
