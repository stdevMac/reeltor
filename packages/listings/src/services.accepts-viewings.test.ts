import { describe, expect, it } from 'vitest';
import { resolveAcceptsViewings } from './services';

describe('resolveAcceptsViewings', () => {
  it('inherits the workspace default when the draft says nothing', () => {
    expect(resolveAcceptsViewings(undefined, true)).toBe(true);
    expect(resolveAcceptsViewings(undefined, false)).toBe(false);
  });

  it('treats a missing scheduling_settings row as enabled, matching DEFAULT_SETTINGS', () => {
    expect(resolveAcceptsViewings(undefined, undefined)).toBe(true);
  });

  it('lets an explicit draft value win over the workspace default', () => {
    expect(resolveAcceptsViewings(false, true)).toBe(false);
    expect(resolveAcceptsViewings(true, false)).toBe(true);
  });
});
