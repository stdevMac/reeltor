type TitleLang = 'en' | 'es' | 'pt';

const PROP_LABEL: Record<TitleLang, Record<string, string>> = {
  en: {
    apartment: 'Apartment',
    house: 'House',
    ph: 'PH',
    land: 'Land',
    office: 'Office',
    commercial: 'Commercial',
    warehouse: 'Warehouse',
  },
  es: {
    apartment: 'Departamento',
    house: 'Casa',
    ph: 'PH',
    land: 'Terreno',
    office: 'Oficina',
    commercial: 'Local comercial',
    warehouse: 'Depósito',
  },
  pt: {
    apartment: 'Apartamento',
    house: 'Casa',
    ph: 'PH',
    land: 'Terreno',
    office: 'Escritório',
    commercial: 'Imóvel comercial',
    warehouse: 'Galpão',
  },
};

const IN: Record<TitleLang, string> = { en: 'in', es: 'en', pt: 'em' };

function titleLang(locale: string | null | undefined): TitleLang {
  if (locale?.startsWith('es')) return 'es';
  if (locale?.startsWith('pt')) return 'pt';
  return 'en';
}

const prettifySlug = (s: string) =>
  s
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');

/**
 * Returns a safe public title for a listing.
 *
 * Priority:
 *   1. `addressPublicPart` — agent-curated public part (e.g. "Av. del Libertador 500")
 *   2. "<PropType> in <neighborhood>" — generic but informative
 *   3. `neighborhood` alone — when no property type
 *   4. prettified slug — last resort, never the raw slug
 *
 * Pass the page locale so the generic form reads "Departamento en Palermo" on a
 * Spanish page; without one it stays English.
 *
 * NEVER uses `addressFull` (private field — must not appear on public surfaces).
 */
export function publicListingTitle(l: {
  addressPublicPart?: string | null;
  neighborhood?: string | null;
  propertyType?: string | null;
  slug: string;
}, locale?: string | null): string {
  const lang = titleLang(locale);
  if (l.addressPublicPart?.trim()) return l.addressPublicPart.trim();
  if (l.neighborhood && l.propertyType)
    return `${PROP_LABEL[lang][l.propertyType] ?? l.propertyType} ${IN[lang]} ${l.neighborhood}`;
  if (l.neighborhood) return l.neighborhood;
  return prettifySlug(l.slug);
}
