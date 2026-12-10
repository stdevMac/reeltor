import { describe, expect, it } from 'vitest';
import {
  SUPPORTED_IMPORT_PORTALS,
  SUPPORTED_IMPORT_PORTAL_LABELS,
  SUPPORTED_IMPORT_PORTAL_LABELS_BY_ID,
  SUPPORTED_IMPORT_PORTALS_DISPLAY,
} from './supported-portals';

describe('SUPPORTED_IMPORT_PORTALS', () => {
  it('matches the pipeline ScraperRegistry (anti-drift)', async () => {
    // Dynamic import mirrors lib/listing-import.ts; fine in a node test env.
    const { ScraperRegistry } = await import('@reeltor/scrapers');
    expect([...SUPPORTED_IMPORT_PORTALS].sort()).toEqual(
      [...ScraperRegistry.supportedSources()].sort(),
    );
  });

  it('has a non-empty label for every registry id and no extras', async () => {
    const { ScraperRegistry } = await import('@reeltor/scrapers');
    const registryIds = new Set(ScraperRegistry.supportedSources());
    const mapIds = Object.keys(SUPPORTED_IMPORT_PORTAL_LABELS_BY_ID);

    expect(mapIds.sort()).toEqual([...registryIds].sort());

    for (const id of mapIds) {
      const label =
        SUPPORTED_IMPORT_PORTAL_LABELS_BY_ID[
          id as keyof typeof SUPPORTED_IMPORT_PORTAL_LABELS_BY_ID
        ];
      expect(typeof label).toBe('string');
      expect(label.trim().length).toBeGreaterThan(0);
    }

    // Derived arrays stay in lockstep with the map.
    expect(SUPPORTED_IMPORT_PORTAL_LABELS).toHaveLength(mapIds.length);
    expect(SUPPORTED_IMPORT_PORTALS).toHaveLength(mapIds.length);
    expect(SUPPORTED_IMPORT_PORTALS_DISPLAY.split(', ')).toEqual(
      SUPPORTED_IMPORT_PORTAL_LABELS,
    );
  });
});
