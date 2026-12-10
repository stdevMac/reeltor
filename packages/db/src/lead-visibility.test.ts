import { describe, expect, it } from 'vitest';
import { visibilityMode } from './lead-visibility';

describe('visibilityMode', () => {
  it('defaults to today behaviour: managers see the org, agents see their own', () => {
    expect(visibilityMode({ role: 'manager', leadVisibility: 'org' })).toBe(
      'org',
    );
    expect(visibilityMode({ role: 'agent', leadVisibility: 'org' })).toBe(
      'actor',
    );
  });

  it('restricts managers too when the owner turns the toggle on', () => {
    expect(
      visibilityMode({ role: 'manager', leadVisibility: 'assigned' }),
    ).toBe('actor');
  });

  it('keeps viewers read-only org-wide unless restricted', () => {
    expect(visibilityMode({ role: 'viewer', leadVisibility: 'org' })).toBe(
      'org',
    );
    expect(
      visibilityMode({ role: 'viewer', leadVisibility: 'assigned' }),
    ).toBe('actor');
  });
});
