import { describe, expect, it } from 'vitest';
import {
  buildLeadMatchAlert,
  leadMatchDedupeKey,
} from '../src/lib/lead-match-alert';

describe('buildLeadMatchAlert', () => {
  it('is silent when no lead scores above the threshold', () => {
    expect(
      buildLeadMatchAlert({
        matches: [{ leadId: 'a', score: 20 }],
        listingId: 'l1',
        matchingEnabled: true,
      }),
    ).toBeNull();
  });

  it('is silent when the plan does not include matching', () => {
    expect(
      buildLeadMatchAlert({
        matches: [{ leadId: 'a', score: 90 }],
        listingId: 'l1',
        matchingEnabled: false,
      }),
    ).toBeNull();
  });

  it('counts only strong matches', () => {
    expect(
      buildLeadMatchAlert({
        matches: [
          { leadId: 'a', score: 90 },
          { leadId: 'b', score: 70 },
          { leadId: 'c', score: 30 },
        ],
        listingId: 'l1',
        matchingEnabled: true,
      }),
    ).toEqual({
      kind: 'lead_matches_listing',
      data: { count: 2, listingId: 'l1' },
    });
  });

  it('produces a stable dedupe key per listing and day', () => {
    const at = new Date('2026-07-24T10:00:00Z');
    expect(leadMatchDedupeKey('l1', at)).toBe('listing:l1:matches:2026-07-24');
  });
});
