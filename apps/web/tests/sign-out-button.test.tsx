// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/auth', () => ({
  signOut: vi.fn(),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async ({
    locale,
    namespace,
  }: {
    locale: string;
    namespace: string;
  }) => {
    return (key: string) => {
      if (namespace === 'common' && key === 'signOut') {
        return locale === 'es-AR' ? 'Cerrar sesión' : 'Sign out';
      }
      throw new Error(`unexpected translation ${namespace}.${key}`);
    };
  },
}));

import { SignOutButton } from '../src/components/sign-out-button';

afterEach(cleanup);

describe('SignOutButton', () => {
  it('renders the localized sign-out label', async () => {
    render(await SignOutButton({ locale: 'es-AR' }));
    expect(screen.getByRole('button', { name: 'Cerrar sesión' })).toBeTruthy();
  });
});
