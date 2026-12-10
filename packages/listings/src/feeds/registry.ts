import type { MarketCode } from '../markets';
import type { PortalFeedMapper } from './types';
import { reeltorJsonMapper } from './reeltor-json';
import { bayutMapper } from './bayut';
import { propertyfinderMapper } from './propertyfinder';

/**
 * Outbound portal registry. Deliberately the same shape as ScraperRegistry
 * (packages/pipeline/src/scrapers/registry.ts) so an engineer who has added an
 * inbound portal already knows how to add an outbound one: write one module
 * implementing PortalFeedMapper, add one line to MAPPERS.
 */
const MAPPERS: PortalFeedMapper[] = [
  reeltorJsonMapper,
  bayutMapper,
  propertyfinderMapper,
];

export class PortalFeedRegistry {
  static resolve(id: string): PortalFeedMapper | null {
    // Normalize case only. Anything with a separator is a path-traversal
    // attempt against the /feed/{slug}/{file} route, never a portal id.
    const key = (id ?? '').trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(key)) return null;
    return MAPPERS.find((m) => m.id === key) ?? null;
  }

  static ids(): string[] {
    return MAPPERS.map((m) => m.id);
  }

  static all(): readonly PortalFeedMapper[] {
    return MAPPERS;
  }

  /** Mappers offered for a market. An empty `markets` list means all markets. */
  static forMarket(market: MarketCode | null | undefined): PortalFeedMapper[] {
    return MAPPERS.filter(
      (m) => m.markets.length === 0 || (market != null && m.markets.includes(market)),
    );
  }
}
