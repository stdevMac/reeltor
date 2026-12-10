import { describe, expect, it } from 'vitest';
import { nextTabForKey } from './tablist-keyboard';

const TABS = ['overview', 'photos', 'video'] as const;

describe('nextTabForKey', () => {
  it('cycles right and wraps', () => {
    expect(nextTabForKey('ArrowRight', TABS, 'overview')).toBe('photos');
    expect(nextTabForKey('ArrowRight', TABS, 'video')).toBe('overview');
  });

  it('cycles left and wraps', () => {
    expect(nextTabForKey('ArrowLeft', TABS, 'photos')).toBe('overview');
    expect(nextTabForKey('ArrowLeft', TABS, 'overview')).toBe('video');
  });

  it('Home and End jump to the edges', () => {
    expect(nextTabForKey('Home', TABS, 'video')).toBe('overview');
    expect(nextTabForKey('End', TABS, 'overview')).toBe('video');
  });

  it('ignores non-navigation keys and unknown active values', () => {
    expect(nextTabForKey('Enter', TABS, 'overview')).toBeNull();
    expect(nextTabForKey('ArrowRight', TABS, 'nope' as never)).toBeNull();
    expect(nextTabForKey('ArrowRight', [], 'overview')).toBeNull();
  });
});
