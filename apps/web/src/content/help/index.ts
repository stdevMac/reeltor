import { defaultLocale, isLocale, type Locale } from '@reeltor/i18n';
import { EN_HELP } from './en';
import { ES_AR_HELP } from './es-AR';
import { PT_BR_HELP } from './pt-BR';
import { isHelpSlug, type HelpArticle, type HelpCatalog, type HelpSlug } from './types';

export * from './types';

const CATALOGS: Record<Locale, HelpCatalog> = {
  en: EN_HELP,
  'es-AR': ES_AR_HELP,
  'pt-BR': PT_BR_HELP,
};

/** Catalog for a locale. Unknown locales fall back to the default locale. */
export function getHelpArticles(locale: string): HelpCatalog {
  return CATALOGS[isLocale(locale) ? locale : defaultLocale];
}

/** One article, or null when the slug is not one we publish. */
export function getHelpArticle(locale: string, slug: string): HelpArticle | null {
  if (!isHelpSlug(slug)) return null;
  return getHelpArticles(locale)[slug];
}

/** Locale-prefixed href for an article. The one place the URL shape lives. */
export function helpHref(locale: string, slug: HelpSlug): string {
  return `/${locale}/help/${slug}`;
}
