import { describe, expect, it } from 'vitest';
import {
  buildWhatsAppShare,
  revealStorageKey,
  shouldRevealOnLoad,
  type RevealForce,
} from './video-reveal.logic';

describe('revealStorageKey', () => {
  it('namespaces the key by video id', () => {
    expect(revealStorageKey('abc-123')).toBe('reeltor:reveal:abc-123');
  });
});

describe('shouldRevealOnLoad', () => {
  it('plays for a ready, not-yet-celebrated video', () => {
    expect(
      shouldRevealOnLoad({ status: 'ready', alreadyCelebrated: false }),
    ).toBe(true);
  });

  it('stays silent when the video was already celebrated on this device', () => {
    expect(
      shouldRevealOnLoad({ status: 'ready', alreadyCelebrated: true }),
    ).toBe(false);
  });

  it('stays silent for a ready video that finished more than a day ago', () => {
    const now = Date.parse('2026-09-06T12:00:00Z');
    expect(
      shouldRevealOnLoad({
        status: 'ready',
        alreadyCelebrated: false,
        completedAt: '2026-09-01T12:00:00Z',
        now,
      }),
    ).toBe(false);
    expect(
      shouldRevealOnLoad({
        status: 'ready',
        alreadyCelebrated: false,
        completedAt: '2026-09-06T09:30:00Z',
        now,
      }),
    ).toBe(true);
  });

  it('treats a ready row with no completion stamp as stale', () => {
    expect(
      shouldRevealOnLoad({
        status: 'ready',
        alreadyCelebrated: false,
        completedAt: null,
      }),
    ).toBe(false);
  });

  it('stays silent for non-ready statuses regardless of guard', () => {
    for (const status of ['queued', 'processing', 'failed'] as const) {
      expect(shouldRevealOnLoad({ status, alreadyCelebrated: false })).toBe(
        false,
      );
    }
  });

  it('force "on" overrides the guard and a non-ready status (demo / verification)', () => {
    expect(
      shouldRevealOnLoad({
        status: 'ready',
        alreadyCelebrated: true,
        force: 'on',
      }),
    ).toBe(true);
    expect(
      shouldRevealOnLoad({
        status: 'processing',
        alreadyCelebrated: true,
        force: 'on',
      }),
    ).toBe(true);
  });

  it('force "off" suppresses even a fresh ready video', () => {
    expect(
      shouldRevealOnLoad({
        status: 'ready',
        alreadyCelebrated: false,
        force: 'off',
      }),
    ).toBe(false);
  });

  it('force "none" behaves like no override', () => {
    const force: RevealForce = 'none';
    expect(
      shouldRevealOnLoad({ status: 'ready', alreadyCelebrated: false, force }),
    ).toBe(true);
    expect(
      shouldRevealOnLoad({ status: 'ready', alreadyCelebrated: true, force }),
    ).toBe(false);
  });
});

describe('buildWhatsAppShare', () => {
  it('returns null when there is no public url (never builds a dead link)', () => {
    expect(buildWhatsAppShare({ url: null, address: '123 Main St' })).toBeNull();
  });

  it('builds a wa.me link with the default "address · url" message', () => {
    const out = buildWhatsAppShare({
      url: 'https://example.com/en/v/penthouse',
      address: 'Greenwich St, Tribeca',
    });
    expect(out).toBe(
      'https://wa.me/?text=' +
        encodeURIComponent(
          'Greenwich St, Tribeca · https://example.com/en/v/penthouse',
        ),
    );
  });

  it('uses an explicit message template, interpolating {address} and {url}', () => {
    const out = buildWhatsAppShare({
      url: 'https://example.com/en/v/loft',
      address: 'SoHo Loft',
      message: 'Just listed: {address} 🎬 Watch the reel → {url}',
    });
    expect(out).toBe(
      'https://wa.me/?text=' +
        encodeURIComponent(
          'Just listed: SoHo Loft 🎬 Watch the reel → https://example.com/en/v/loft',
        ),
    );
  });

  it('falls back to just the url when address is empty', () => {
    const out = buildWhatsAppShare({
      url: 'https://example.com/en/v/x',
      address: '',
    });
    expect(out).toBe(
      'https://wa.me/?text=' +
        encodeURIComponent('https://example.com/en/v/x'),
    );
  });

  it('encodes reserved characters in the message safely', () => {
    const out = buildWhatsAppShare({
      url: 'https://example.com/en/v/a?b=c&d=e',
      address: 'Apt #4 & Co.',
    });
    // The whole text must be percent-encoded so & / # / ? don't break the link.
    expect(out).toContain('%26'); // &
    expect(out).toContain('%23'); // #
    expect(out).not.toContain('&d=e'); // raw query must not leak through
  });
});
