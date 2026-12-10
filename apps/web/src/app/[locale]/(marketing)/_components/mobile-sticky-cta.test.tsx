// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

vi.mock('@/lib/client-session-status', () => ({
  fetchSignedInStatus: async () => false,
}));

import { MobileStickyCta } from './mobile-sticky-cta';

type Cb = (entries: Partial<IntersectionObserverEntry>[]) => void;
const observers: { target: Element; cb: Cb }[] = [];

class FakeIO {
  private cb: Cb;
  constructor(cb: Cb) {
    this.cb = cb;
  }
  observe(target: Element) {
    observers.push({ target, cb: this.cb });
  }
  disconnect() {}
}

function fire(target: Element, entry: Partial<IntersectionObserverEntry>) {
  for (const o of observers) if (o.target === target) act(() => o.cb([entry]));
}

const props = {
  anchorId: 'hero',
  publicHref: '/en/demo',
  publicLabel: 'See the demo',
  dashboardHref: '/en/app',
  dashboardLabel: 'Dashboard',
  secondaryHref: '/en/sign-up',
  secondaryLabel: 'Start free',
};

describe('MobileStickyCta', () => {
  beforeEach(() => {
    observers.length = 0;
    vi.stubGlobal('IntersectionObserver', FakeIO);
    document.body.innerHTML = '<section id="hero"></section><footer></footer>';
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('stays hidden while the hero is on screen', () => {
    render(<MobileStickyCta {...props} />);
    expect(screen.queryByTestId('mobile-sticky-cta')).toBeNull();
  });

  it('appears once the hero has scrolled above the viewport', () => {
    render(<MobileStickyCta {...props} />);
    fire(document.getElementById('hero')!, {
      isIntersecting: false,
      boundingClientRect: { bottom: -120 } as DOMRectReadOnly,
    });
    const bar = screen.getByTestId('mobile-sticky-cta');
    expect(bar.className).toContain('lg:hidden');
    expect(bar.getAttribute('data-cookie-consent-avoid-bottom')).toBe('true');
    expect(screen.getByRole('link', { name: /see the demo/i }).getAttribute('href')).toBe('/en/demo');
    expect(screen.getByRole('link', { name: 'Start free' }).getAttribute('href')).toBe('/en/sign-up');
  });

  it('does not appear when the hero is merely below the fold (page top on reload)', () => {
    render(<MobileStickyCta {...props} />);
    fire(document.getElementById('hero')!, {
      isIntersecting: false,
      boundingClientRect: { bottom: 2000 } as DOMRectReadOnly,
    });
    expect(screen.queryByTestId('mobile-sticky-cta')).toBeNull();
  });

  it('retires while the footer is visible so it never covers footer links', () => {
    render(<MobileStickyCta {...props} />);
    fire(document.getElementById('hero')!, {
      isIntersecting: false,
      boundingClientRect: { bottom: -120 } as DOMRectReadOnly,
    });
    fire(document.querySelector('footer')!, { isIntersecting: true });
    expect(screen.queryByTestId('mobile-sticky-cta')).toBeNull();
  });
});
