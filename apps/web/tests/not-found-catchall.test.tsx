/**
 * L18 — Branded locale-aware 404 for unmatched URLs.
 *
 * A URL matching no [locale] segment (e.g. /en/this-does-not-exist) used to
 * fall through to Next's unstyled default 404 because there was no root
 * not-found.tsx and no [locale] catch-all. The fix adds a catch-all page
 * ([locale]/[...rest]/page.tsx) that calls notFound(), routing unmatched
 * locale paths into the existing branded [locale]/not-found.tsx boundary.
 *
 * No Postgres needed — we mock next/navigation's notFound and assert the
 * catch-all page invokes it.
 */
import { describe, it, expect, vi } from 'vitest';

const notFoundSpy = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});

vi.mock('next/navigation', () => ({
  notFound: notFoundSpy,
}));

describe('locale catch-all not-found page (L18)', () => {
  it('calls notFound() for any unmatched locale path', async () => {
    const mod = await import('../src/app/[locale]/[...rest]/page');
    const CatchAll = mod.default;
    await expect(
      CatchAll({ params: Promise.resolve({ locale: 'en', rest: ['this-does-not-exist'] }) }),
    ).rejects.toThrow('NEXT_NOT_FOUND');
    expect(notFoundSpy).toHaveBeenCalled();
  });
});
