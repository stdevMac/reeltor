import { describe, expect, it } from 'vitest';
import { isSalesConciergePath } from '@/lib/assistant/concierge-paths';
import { CONCIERGE_LIMITS } from '@/lib/assistant/concierge-limits';

describe('isSalesConciergePath', () => {
  it('allows marketing pages', () => {
    expect(isSalesConciergePath('/')).toBe(true);
    expect(isSalesConciergePath('/pricing')).toBe(true);
    expect(isSalesConciergePath('/compare')).toBe(true);
    expect(isSalesConciergePath('/about')).toBe(true);
  });

  it('blocks app, auth, and listing pages', () => {
    expect(isSalesConciergePath('/app/listings')).toBe(false);
    expect(isSalesConciergePath('/sign-in')).toBe(false);
    expect(isSalesConciergePath('/sign-up')).toBe(false);
    expect(isSalesConciergePath('/u/agent-slug')).toBe(false);
    expect(isSalesConciergePath('/p/listing-slug')).toBe(false);
  });
});

describe('CONCIERGE_LIMITS', () => {
  it('defaults retention to ~90 days', () => {
    expect(CONCIERGE_LIMITS.transcriptRetentionDays).toBe(90);
  });
});
