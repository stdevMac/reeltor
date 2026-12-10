import { describe, expect, it } from 'vitest';
import { isNavItemActive } from './nav-active';

describe('isNavItemActive (UX-02 company listings dual-highlight)', () => {
  it('marks exact dashboard only on /app', () => {
    expect(isNavItemActive('/app', '/app', true)).toBe(true);
    expect(isNavItemActive('/app/listings', '/app', true)).toBe(false);
  });

  it('keeps personal listing detail routes under Listings', () => {
    expect(isNavItemActive('/app/listings', '/app/listings')).toBe(true);
    expect(isNavItemActive('/app/listings/abc-123', '/app/listings')).toBe(
      true,
    );
    expect(
      isNavItemActive('/app/listings/abc-123/edit', '/app/listings'),
    ).toBe(true);
  });

  it('excludes /app/listings/company from primary Listings', () => {
    expect(isNavItemActive('/app/listings/company', '/app/listings')).toBe(
      false,
    );
    expect(
      isNavItemActive('/app/listings/company/xyz', '/app/listings'),
    ).toBe(false);
  });

  it('still marks Company listings as active on its own href', () => {
    expect(
      isNavItemActive('/app/listings/company', '/app/listings/company'),
    ).toBe(true);
    expect(
      isNavItemActive('/app/listings/company/xyz', '/app/listings/company'),
    ).toBe(true);
  });
});
