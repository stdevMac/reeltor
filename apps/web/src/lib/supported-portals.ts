/**
 * Portal ids + display labels the URL importer supports, mirrored from
 * `ScraperRegistry.supportedSources()` in @reeltor/pipeline.
 *
 * Single Record map is the source of truth so ids and labels cannot drift.
 * Display order is AR portals first (primary market), then the rest.
 * Kept as a plain constant so server components and copy can reference the
 * list without importing the nine scraper modules (web only ever loads the
 * registry lazily — see lib/listing-import.ts). The unit test in
 * supported-portals.test.ts asserts this map matches the registry.
 */
export const SUPPORTED_IMPORT_PORTAL_LABELS_BY_ID = {
  zonaprop: 'Zonaprop',
  argenprop: 'Argenprop',
  properati: 'Properati',
  inmuebles24: 'Inmuebles24',
  idealista: 'Idealista',
  bayut: 'Bayut',
  propertyfinder: 'PropertyFinder',
  dubizzle: 'Dubizzle',
  rightmove: 'Rightmove',
  vivareal: 'VivaReal',
  zapimoveis: 'ZAP Imoveis',
  imovelweb: 'Imovelweb',
  olximoveis: 'OLX Imoveis',
} as const;

export type SupportedImportPortalId =
  keyof typeof SUPPORTED_IMPORT_PORTAL_LABELS_BY_ID;

/** Portal ids derived from the label map (order = display order). */
export const SUPPORTED_IMPORT_PORTALS = Object.keys(
  SUPPORTED_IMPORT_PORTAL_LABELS_BY_ID,
) as SupportedImportPortalId[];

/** Ordered display names derived from the same map. */
export const SUPPORTED_IMPORT_PORTAL_LABELS = Object.values(
  SUPPORTED_IMPORT_PORTAL_LABELS_BY_ID,
);

/** Comma-joined display string for ICU `{portals}` interpolation. */
export const SUPPORTED_IMPORT_PORTALS_DISPLAY =
  SUPPORTED_IMPORT_PORTAL_LABELS.join(', ');
