const OG_LOCALE: Record<string, string> = { 'es-AR': 'es_AR', en: 'en_US', 'pt-BR': 'pt_BR' };

export function buildPublicOpenGraph(locale: string, siteName = 'Realtor') {
  const self = OG_LOCALE[locale] ?? 'es_AR';
  return {
    siteName: siteName.trim() || 'Realtor',
    locale: self,
    alternateLocale: Object.values(OG_LOCALE).filter((l) => l !== self),
  };
}

export const PUBLIC_ROBOTS = { 'max-image-preview': 'large', 'max-snippet': -1 } as const;
