import { describe, it, expect } from 'vitest';
import { isChallengePage, usableListingOrThrow } from '../../src/scrapers/challenge';
import { normalizeListing } from '../../src/scrapers/normalize-listing';

const ok = normalizeListing({ source: 's', address: 'Calle 1', photos: ['https://cdn/x.jpg'] });
const empty = normalizeListing({ source: 's', address: 'Unknown address', photos: [] });

describe('challenge', () => {
  it('detects a Cloudflare interstitial', () => {
    expect(isChallengePage('<div id="challenge-running"></div>')).toBe(true);
    expect(isChallengePage('window._cf_chl_opt={}')).toBe(true);
    expect(isChallengePage('<html>real listing</html>')).toBe(false);
  });
  it('returns the listing when it has data', () => {
    expect(usableListingOrThrow('<html>', () => ok, 's')).toBe(ok);
  });
  it('throws challenge error on a challenge page with no data', () => {
    expect(() => usableListingOrThrow('<div id="challenge-running">', () => empty, 's')).toThrow(/anti-bot/i);
  });
  it('throws empty error otherwise', () => {
    expect(() => usableListingOrThrow('<html></html>', () => empty, 's')).toThrow(/no listing data/i);
  });
});
