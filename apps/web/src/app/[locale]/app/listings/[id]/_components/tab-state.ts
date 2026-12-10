/** The listing-page tabs, in display order. */
export const TAB_IDS = [
  'overview', 'photos', 'video', 'details', 'publishing', 'leads', 'activity',
] as const;

export type TabId = (typeof TAB_IDS)[number];

/**
 * Coerce an arbitrary ?tab= value to a known tab, defaulting to overview.
 * Also accepts legacy Spanish param values so bookmarked/shared URLs still land
 * on the correct tab after the rename.
 */
const LEGACY_MAP: Record<string, TabId> = {
  resumen: 'overview',
  fotos: 'photos',
  detalles: 'details',
  publicacion: 'publishing',
  actividad: 'activity',
};

export function normalizeTab(value: string | null | undefined): TabId {
  const v = value ?? '';
  if ((TAB_IDS as readonly string[]).includes(v)) return v as TabId;
  if (v in LEGACY_MAP) return LEGACY_MAP[v]!;
  return 'overview';
}
