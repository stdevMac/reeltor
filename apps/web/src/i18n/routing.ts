import { defineRouting } from 'next-intl/routing';
import { locales, defaultLocale } from '@reeltor/i18n';

export const routing = defineRouting({
  locales: [...locales],
  defaultLocale,
  localePrefix: 'always',
});
