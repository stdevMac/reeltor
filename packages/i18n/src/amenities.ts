/**
 * The amenities the listing form offers as buttons, with the words agents and
 * portals use for them. A button stores the key; imports, the free-text box and
 * older listings hold words. This file loads no catalog, so client components
 * can import it.
 *
 * Only words that mean the same belong here. A "terraza" is a terrace, not a
 * rooftop or a balcony, and a "patio" is no garden.
 */
const WORDS = {
  pool: {
    en: ['pool', 'swimming pool'],
    es: ['pileta', 'piscina', 'alberca'],
    pt: ['piscina'],
  },
  gym: { en: ['gym'], es: ['gimnasio', 'gym'], pt: ['academia'] },
  balcony: { en: ['balcony'], es: ['balcon'], pt: ['varanda', 'sacada'] },
  elevator: { en: ['elevator', 'lift'], es: ['ascensor', 'elevador'], pt: ['elevador'] },
  laundry: { en: ['laundry', 'laundry room'], es: ['lavadero'], pt: ['lavanderia'] },
  security: { en: ['security'], es: ['seguridad'], pt: ['seguranca'] },
  storage: { en: ['storage'], es: ['baulera', 'deposito'], pt: ['deposito'] },
  rooftop: { en: ['rooftop'], es: ['rooftop'], pt: ['rooftop'] },
  terrace: { en: ['terrace'], es: ['terraza'], pt: ['terraco'] },
  patio: { en: ['patio'], es: ['patio'], pt: ['patio', 'quintal'] },
  bbq: {
    en: ['bbq', 'barbecue', 'grill'],
    es: ['parrilla', 'asador'],
    pt: ['churrasqueira'],
  },
  garden: { en: ['garden'], es: ['jardin'], pt: ['jardim'] },
  ac: {
    en: ['ac', 'a/c', 'air conditioning'],
    es: ['aire acondicionado'],
    pt: ['ar condicionado'],
  },
  heating: { en: ['heating'], es: ['calefaccion'], pt: ['aquecimento'] },
  furnished: { en: ['furnished'], es: ['amoblado', 'amueblado'], pt: ['mobiliado'] },
} as const;

export type AmenityKey = keyof typeof WORDS;
type Language = 'en' | 'es' | 'pt';

export const AMENITY_KEYS = Object.keys(WORDS) as AmenityKey[];

const KEY_BY_WORD = new Map<string, AmenityKey>(
  AMENITY_KEYS.flatMap((key) => {
    const { en, es, pt } = WORDS[key];
    return [...en, ...es, ...pt].map((word) => [word, key] as const);
  }),
);

const fold = (value: string) =>
  value
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[\s-]+/g, ' ')
    .trim();

/** The form's button for an amenity written in any of our languages. */
export function amenityKey(value: string): AmenityKey | null {
  return KEY_BY_WORD.get(fold(value)) ?? null;
}

/**
 * The button whose label a reader of `language` needs instead of `value`: null
 * for the agent's own word in that language, and for words we do not know.
 */
export function amenityToTranslate(value: string, language: Language): AmenityKey | null {
  const key = amenityKey(value);
  if (!key || value.trim() === key) return key;
  return (WORDS[key][language] as readonly string[]).includes(fold(value)) ? null : key;
}
