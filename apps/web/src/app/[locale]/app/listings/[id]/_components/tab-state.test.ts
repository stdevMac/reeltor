import { describe, expect, it } from 'vitest';
import { TAB_IDS, normalizeTab, type TabId } from './tab-state';

describe('TAB_IDS', () => {
  it('lists the seven tabs in canonical (locale-independent) order', () => {
    expect(TAB_IDS).toEqual([
      'overview', 'photos', 'video', 'details', 'publishing', 'leads', 'activity',
    ]);
  });
});

describe('normalizeTab', () => {
  it('returns a known canonical tab unchanged', () => {
    expect(normalizeTab('photos')).toBe<TabId>('photos');
  });
  it('maps legacy Spanish tab params to canonical equivalents', () => {
    expect(normalizeTab('fotos')).toBe<TabId>('photos');
    expect(normalizeTab('publicacion')).toBe<TabId>('publishing');
    expect(normalizeTab('actividad')).toBe<TabId>('activity');
    expect(normalizeTab('detalles')).toBe<TabId>('details');
    expect(normalizeTab('resumen')).toBe<TabId>('overview');
  });
  it('falls back to overview for an unknown value', () => {
    expect(normalizeTab('bogus')).toBe<TabId>('overview');
  });
  it('falls back to overview for null/undefined', () => {
    expect(normalizeTab(null)).toBe<TabId>('overview');
    expect(normalizeTab(undefined)).toBe<TabId>('overview');
  });
});
