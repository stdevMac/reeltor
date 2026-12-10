import { describe, expect, it } from 'vitest';
import {
  ASPECT_DIMENSIONS,
  DEFAULT_POST_ASPECTS,
  isListingTemplate,
  MARKETING_TABS,
  normalizeAspects,
  normalizeTemplate,
  type MarketingAspect,
} from './model';

describe('marketing model helpers', () => {
  it('normalizes known templates and rejects unknown templates', () => {
    expect(normalizeTemplate('open_house')).toBe('open_house');
    expect(normalizeTemplate('bad')).toBeNull();
  });

  it('knows which templates require a listing', () => {
    expect(isListingTemplate('just_listed')).toBe(true);
    expect(isListingTemplate('brand_card')).toBe(false);
  });

  it('normalizes selected aspects and defaults to all three', () => {
    expect(normalizeAspects([])).toEqual(['1x1', '4x5', '9x16']);
    expect(normalizeAspects(['9x16', 'bad', '1x1'] as MarketingAspect[])).toEqual(['9x16', '1x1']);
  });

  it('declares exact output dimensions', () => {
    expect(ASPECT_DIMENSIONS['4x5']).toEqual({ width: 1080, height: 1350 });
  });

  it('defaults quick-post aspects to story + feed', () => {
    expect(DEFAULT_POST_ASPECTS).toEqual(['9x16', '1x1']);
  });

  it('exposes a single marketing surface tab key', () => {
    expect(MARKETING_TABS).toEqual(['post']);
  });
});
