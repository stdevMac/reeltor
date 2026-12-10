import { describe, expect, it } from 'vitest';
import { PortalFeedRegistry } from '../../src/feeds/registry';

describe('PortalFeedRegistry', () => {
  it('resolves a registered portal by id', () => {
    const mapper = PortalFeedRegistry.resolve('reeltor');
    expect(mapper).not.toBeNull();
    expect(mapper!.format).toBe('json');
  });

  it('returns null for an unknown portal', () => {
    expect(PortalFeedRegistry.resolve('not-a-portal')).toBeNull();
  });

  it('is case-insensitive on the id but never resolves a path traversal', () => {
    expect(PortalFeedRegistry.resolve('REELTOR')?.id).toBe('reeltor');
    expect(PortalFeedRegistry.resolve('../../etc/passwd')).toBeNull();
    expect(PortalFeedRegistry.resolve('')).toBeNull();
  });

  it('lists ids and filters by market with a market-agnostic fallback', () => {
    expect(PortalFeedRegistry.ids()).toContain('reeltor');
    // The generic mapper declares no markets, so it is offered everywhere.
    expect(PortalFeedRegistry.forMarket('BR').map((m) => m.id)).toContain('reeltor');
    expect(PortalFeedRegistry.forMarket('AR').map((m) => m.id)).toContain('reeltor');
  });

  it('never returns two mappers with the same id', () => {
    const ids = PortalFeedRegistry.ids();
    expect(new Set(ids).size).toBe(ids.length);
  });
});
