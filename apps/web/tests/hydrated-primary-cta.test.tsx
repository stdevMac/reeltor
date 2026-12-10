// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { HydratedPrimaryCta } from '../src/app/[locale]/(marketing)/_components/hydrated-primary-cta';
import { HydratedGuestSlot } from '../src/app/[locale]/(marketing)/_components/hydrated-guest-slot';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('HydratedPrimaryCta (UX-02 body CTAs)', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          ({ ok: true, json: async () => ({ signedIn: false }) }) as Response,
      ),
    );
  });

  it('renders the public demo CTA by default (cacheable SSR shell)', () => {
    render(
      <HydratedPrimaryCta
        publicHref="/en/demo"
        publicLabel="Try the demo"
        dashboardHref="/en/app"
        dashboardLabel="Dashboard"
      />,
    );
    const a = screen.getByRole('link');
    expect(a.getAttribute('href')).toBe('/en/demo');
    expect(a.textContent).toContain('Try the demo');
  });

  it('swaps to Dashboard when session status is authenticated', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          ({ ok: true, json: async () => ({ signedIn: true }) }) as Response,
      ),
    );
    render(
      <HydratedPrimaryCta
        publicHref="/en/demo"
        publicLabel="Try the demo"
        dashboardHref="/en/app"
        dashboardLabel="Dashboard"
      />,
    );
    await waitFor(() => {
      const a = screen.getByRole('link');
      expect(a.getAttribute('href')).toBe('/en/app');
      expect(a.textContent).toContain('Dashboard');
    });
  });
});

describe('HydratedGuestSlot', () => {
  it('hides children after hydrate when signed in', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(
        async () =>
          ({ ok: true, json: async () => ({ signedIn: true }) }) as Response,
      ),
    );
    render(
      <HydratedGuestSlot>
        <span>guest-only</span>
      </HydratedGuestSlot>,
    );
    expect(screen.getByText('guest-only')).toBeTruthy();
    await waitFor(() => {
      expect(screen.queryByText('guest-only')).toBeNull();
    });
  });
});
