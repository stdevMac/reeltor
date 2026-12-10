// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };

// Spies that will record what next-intl's router.replace was called with.
// Defined OUTSIDE the mock factory so the test can reference them after
// rendering — vi.mock factories run before module imports, so referenced
// closure variables must be top-level.
const replaceSpy = vi.fn();
let mockPathname = '/app/listings';

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({
    replace: replaceSpy,
    push: vi.fn(),
    back: vi.fn(),
    forward: vi.fn(),
    refresh: vi.fn(),
    prefetch: vi.fn(),
  }),
  usePathname: () => mockPathname,
  Link: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

// Import AFTER the mock so the component picks up the mocked navigation hooks.
import { LocaleSwitcher } from '../src/app/[locale]/app/_components/locale-switcher';

afterEach(() => {
  cleanup();
  replaceSpy.mockReset();
  mockPathname = '/app/listings';
});

function renderSwitcher(currentLocale: 'en' | 'es-AR' | 'pt-BR') {
  return render(
    <NextIntlClientProvider locale={currentLocale} messages={enMessages}>
      <LocaleSwitcher currentLocale={currentLocale} />
    </NextIntlClientProvider>,
  );
}

describe('LocaleSwitcher', () => {
  it('renders all locales as menu items (one per available locale)', () => {
    renderSwitcher('en');
    // The picker is now a globe-icon trigger that opens a popover menu; each
    // locale is a `menuitemradio` carrying a stable data-locale hook. This
    // scales to N languages — the menu lists whatever `locales` contains.
    const es = document.querySelector('[data-locale="es-AR"]') as HTMLButtonElement | null;
    const en = document.querySelector('[data-locale="en"]') as HTMLButtonElement | null;
    const pt = document.querySelector('[data-locale="pt-BR"]') as HTMLButtonElement | null;
    expect(es).not.toBeNull();
    expect(en).not.toBeNull();
    expect(pt).not.toBeNull();
    // Accessible names follow the switchTo/current i18n pattern.
    expect(es?.getAttribute('aria-label')).toMatch(/switch to es-AR/i);
    expect(en?.getAttribute('aria-label')).toMatch(/current language: en/i);
    expect(pt?.getAttribute('aria-label')).toMatch(/switch to pt-BR/i);
  });

  it('exposes a globe trigger with menu semantics', () => {
    renderSwitcher('en');
    const trigger = screen.getByRole('button', { name: /change language/i });
    expect(trigger.getAttribute('aria-haspopup')).toBe('menu');
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('clicking "es-AR" while on /en/app/listings rewrites URL to es-AR locale', () => {
    mockPathname = '/app/listings';
    renderSwitcher('en');

    // The button rendered for the "es-AR" locale carries a data-locale attribute.
    const esButton = document.querySelector('[data-locale="es-AR"]') as HTMLButtonElement | null;
    expect(esButton).not.toBeNull();
    fireEvent.click(esButton!);

    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(replaceSpy).toHaveBeenCalledWith('/app/listings', { locale: 'es-AR' });
  });

  it('clicking the currently-active locale is a no-op', () => {
    renderSwitcher('en');
    const enButton = document.querySelector('[data-locale="en"]') as HTMLButtonElement;
    fireEvent.click(enButton);
    expect(replaceSpy).not.toHaveBeenCalled();
  });

  it('marks the active locale with aria-current', () => {
    renderSwitcher('es-AR');
    const active = document.querySelector('[data-locale="es-AR"]') as HTMLButtonElement;
    const inactive = document.querySelector('[data-locale="en"]') as HTMLButtonElement;
    expect(active.getAttribute('aria-current')).toBe('true');
    expect(inactive.getAttribute('aria-current')).toBeNull();
  });

  it('uses next-intl/navigation (not raw next/navigation) — verified by mock surface', () => {
    // If the component had reached for `next/navigation`, our mock of
    // `@/i18n/navigation` would never be hit and replaceSpy wouldn't fire.
    renderSwitcher('en');
    fireEvent.click(document.querySelector('[data-locale="pt-BR"]') as HTMLButtonElement);
    expect(replaceSpy).toHaveBeenCalledWith('/app/listings', { locale: 'pt-BR' });
  });
});
