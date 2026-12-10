// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const replace = vi.fn();
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => '/app/listings',
  useRouter: () => ({ replace }),
  Link: ({ href, children, ...rest }: React.ComponentProps<'a'>) => (
    <a href={String(href)} {...rest}>{children}</a>
  ),
}));

import { AccountMenu, accountInitials } from '../src/app/[locale]/app/_components/account-menu';

const labels = {
  trigger: 'Open account menu',
  settings: 'Profile and settings',
  admin: 'Admin',
  language: 'Language',
  cookies: 'Cookie preferences',
  languages: { en: 'English', 'es-AR': 'Español', 'pt-BR': 'Português' },
};

afterEach(() => {
  cleanup();
  replace.mockReset();
});

function renderMenu(overrides: Partial<React.ComponentProps<typeof AccountMenu>> = {}) {
  return render(
    <AccountMenu
      account={{ name: 'Ana Silva', email: 'ana@example.com', image: 'https://example.com/a.jpg', planLabel: 'Pro plan', locale: 'en' }}
      labels={labels}
      signOut={<button type="submit" data-testid="sign-out">Sign out</button>}
      {...overrides}
    />,
  );
}

describe('AccountMenu', () => {
  it('derives localized initials robustly', () => {
    expect(accountInitials('Ana María Silva', 'ana@example.com')).toBe('AS');
    expect(accountInitials('', 'broker@example.com')).toBe('B');
  });

  it('shows avatar, identity and plan in its compact trigger', () => {
    renderMenu();
    expect(screen.getByRole('img', { name: 'Ana Silva' })).toBeTruthy();
    expect(screen.getByText('Ana Silva')).toBeTruthy();
    expect(screen.getByText('ana@example.com')).toBeTruthy();
    expect(screen.getByText('Pro plan')).toBeTruthy();
  });

  it('falls back to initials without removing the fixed avatar frame after image error', () => {
    renderMenu();
    fireEvent.error(screen.getByRole('img', { name: 'Ana Silva' }));
    expect(screen.queryByRole('img', { name: 'Ana Silva' })).toBeNull();
    expect(screen.getByTestId('account-avatar').textContent).toBe('AS');
    expect(screen.getByTestId('account-avatar').className).toContain('h-9');
  });

  it('tries the fallback avatar before initials when the primary image fails', () => {
    renderMenu({
      account: {
        name: 'Ana Silva',
        email: 'ana@example.com',
        image: 'https://media.example.com/uploaded.jpg',
        fallbackImage: 'https://lh3.googleusercontent.com/google.jpg',
        planLabel: 'Pro plan',
        locale: 'en',
      },
    });

    fireEvent.error(screen.getByRole('img', { name: 'Ana Silva' }));
    expect(screen.getByRole('img', { name: 'Ana Silva' }).getAttribute('src')).toBe(
      'https://lh3.googleusercontent.com/google.jpg',
    );
    fireEvent.error(screen.getByRole('img', { name: 'Ana Silva' }));
    expect(screen.queryByRole('img', { name: 'Ana Silva' })).toBeNull();
    expect(screen.getByTestId('account-avatar').textContent).toBe('AS');
  });

  it('does not retry the same URL when primary and fallback avatars match', () => {
    renderMenu({
      account: {
        name: 'Ana Silva',
        email: 'ana@example.com',
        image: 'https://lh3.googleusercontent.com/google.jpg',
        fallbackImage: 'https://lh3.googleusercontent.com/google.jpg',
        planLabel: 'Pro plan',
        locale: 'en',
      },
    });

    fireEvent.error(screen.getByRole('img', { name: 'Ana Silva' }));
    expect(screen.queryByRole('img', { name: 'Ana Silva' })).toBeNull();
    expect(screen.getByTestId('account-avatar').textContent).toBe('AS');
  });

  it('opens accessible actions and preserves the supplied sign-out control', () => {
    renderMenu({ onCookiePreferences: vi.fn() });
    const trigger = screen.getByRole('button', { name: labels.trigger });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('menu')).toBeTruthy();
    expect(screen.getByRole('menuitem', { name: labels.settings }).getAttribute('href')).toBe('/app/settings');
    expect(screen.getByRole('menuitem', { name: labels.cookies })).toBeTruthy();
    expect(screen.getByTestId('sign-out')).toBeTruthy();
    fireEvent.click(screen.getByRole('menuitem', { name: 'Español' }));
    expect(replace).toHaveBeenCalledWith('/app/listings', { locale: 'es-AR' });
  });

  it('closes and restores trigger focus when the active locale is selected', () => {
    renderMenu();
    const trigger = screen.getByRole('button', { name: labels.trigger });
    fireEvent.click(trigger);
    fireEvent.click(screen.getByRole('menuitem', { name: 'English' }));
    expect(replace).not.toHaveBeenCalled();
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes the menu before navigating to settings', () => {
    renderMenu();
    fireEvent.click(screen.getByRole('button', { name: labels.trigger }));
    fireEvent.click(screen.getByRole('menuitem', { name: labels.settings }));
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('hides cookie preferences until a consent handler is wired', () => {
    renderMenu();
    fireEvent.click(screen.getByRole('button', { name: labels.trigger }));
    expect(screen.queryByRole('menuitem', { name: labels.cookies })).toBeNull();
  });

  it('opens cookie preferences and closes the menu', () => {
    const onCookiePreferences = vi.fn();
    renderMenu({ onCookiePreferences });
    fireEvent.click(screen.getByRole('button', { name: labels.trigger }));
    fireEvent.click(screen.getByRole('menuitem', { name: labels.cookies }));
    expect(onCookiePreferences).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('dismisses with Escape and returns focus to the trigger', () => {
    renderMenu();
    const trigger = screen.getByRole('button', { name: labels.trigger });
    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('moves focus through menu actions with arrow keys', () => {
    renderMenu();
    fireEvent.click(screen.getByRole('button', { name: labels.trigger }));
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(document, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(items[1]);
    fireEvent.keyDown(document, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(items[0]);
  });

  it('opens from the trigger with ArrowDown/ArrowUp at the first/last action', () => {
    renderMenu({ onCookiePreferences: vi.fn() });
    const trigger = screen.getByRole('button', { name: labels.trigger });
    fireEvent.keyDown(trigger, { key: 'ArrowDown' });
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0]);
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    const items = screen.getAllByRole('menuitem');
    expect(document.activeElement).toBe(items.at(-1));
  });

  it('resets ordinary pointer activation to first-item focus after an ArrowUp open', () => {
    renderMenu();
    const trigger = screen.getByRole('button', { name: labels.trigger });
    fireEvent.keyDown(trigger, { key: 'ArrowUp' });
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem').at(-1));
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(trigger);
    expect(document.activeElement).toBe(screen.getAllByRole('menuitem')[0]);
  });

  it('supports Home/End and closes on Tab without trapping or restoring trigger focus', () => {
    renderMenu({ onCookiePreferences: vi.fn() });
    const trigger = screen.getByRole('button', { name: labels.trigger });
    fireEvent.click(trigger);
    const items = screen.getAllByRole('menuitem');
    fireEvent.keyDown(document, { key: 'End' });
    expect(document.activeElement).toBe(items.at(-1));
    fireEvent.keyDown(document, { key: 'Home' });
    expect(document.activeElement).toBe(items[0]);
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).not.toBe(trigger);
  });

  it('dismisses on click outside and returns focus to the trigger', () => {
    renderMenu();
    const trigger = screen.getByRole('button', { name: labels.trigger });
    fireEvent.click(trigger);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('hides the admin item for non-admins and shows it for admins', () => {
    renderMenu();
    fireEvent.click(screen.getByRole('button', { name: 'Open account menu' }));
    expect(screen.queryByRole('menuitem', { name: /admin/i })).toBeNull();
    cleanup();

    renderMenu({ isAdmin: true });
    fireEvent.click(screen.getByRole('button', { name: 'Open account menu' }));
    const item = screen.getByRole('menuitem', { name: 'Admin' });
    expect(item.getAttribute('href')).toBe('/app/admin');
  });
});
