// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  allowsOptionalTracking,
  clearOptionalStorage,
  CONSENT_STORAGE_KEY,
  getServerConsentSnapshot,
  readConsent,
  resetConsent,
  subscribeConsent,
  writeConsent,
} from './consent';

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  localStorage.clear();
});

describe('consent store', () => {
  it('starts unset and only allows optional tracking for all', () => {
    expect(readConsent()).toBe('unset');
    expect(allowsOptionalTracking()).toBe(false);
    expect(allowsOptionalTracking('unset')).toBe(false);
    expect(allowsOptionalTracking('essential')).toBe(false);
    expect(allowsOptionalTracking('all')).toBe(true);
  });

  it('persists essential and all choices under cookie_consent only', () => {
    writeConsent('essential');
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe('essential');
    expect(readConsent()).toBe('essential');
    expect(allowsOptionalTracking()).toBe(false);

    writeConsent('all');
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe('all');
    expect(readConsent()).toBe('all');
    expect(allowsOptionalTracking()).toBe(true);
  });

  it('notifies subscribers on write and reset without requiring a reload', () => {
    const listener = vi.fn();
    const unsub = subscribeConsent(listener);

    writeConsent('all');
    expect(listener).toHaveBeenCalledTimes(1);

    writeConsent('essential');
    expect(listener).toHaveBeenCalledTimes(2);

    resetConsent();
    expect(listener).toHaveBeenCalledTimes(3);
    expect(readConsent()).toBe('unset');

    unsub();
    writeConsent('all');
    expect(listener).toHaveBeenCalledTimes(3);
  });

  it('clears optional tracker keys when withdrawing from all to essential', () => {
    localStorage.setItem('reeltor:view:abc', String(Date.now()));
    localStorage.setItem('reeltor:share:abc', String(Date.now()));
    localStorage.setItem(CONSENT_STORAGE_KEY, 'all');
    localStorage.setItem('unrelated_key', 'keep-me');

    writeConsent('essential');

    expect(localStorage.getItem('reeltor:view:abc')).toBeNull();
    expect(localStorage.getItem('reeltor:share:abc')).toBeNull();
    expect(localStorage.getItem('unrelated_key')).toBe('keep-me');
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe('essential');
  });

  it('clearOptionalStorage is a no-op for essential preference storage', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'all');
    localStorage.setItem('reeltor:view:x', '1');
    clearOptionalStorage();
    expect(localStorage.getItem(CONSENT_STORAGE_KEY)).toBe('all');
    expect(localStorage.getItem('reeltor:view:x')).toBeNull();
  });

  it('treats invalid stored values as unset', () => {
    localStorage.setItem(CONSENT_STORAGE_KEY, 'maybe');
    expect(readConsent()).toBe('unset');
  });

  it('server snapshot is always unset', () => {
    expect(getServerConsentSnapshot()).toBe('unset');
  });
});
