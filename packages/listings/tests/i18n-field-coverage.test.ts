import { describe, expect, it } from 'vitest';
import { PUBLIC_FIELDS } from '../src/visibility';
import en from '../../i18n/src/messages/en.json';
import esAR from '../../i18n/src/messages/es-AR.json';
import ptBR from '../../i18n/src/messages/pt-BR.json';

// Regression guard for the "raw i18n key" class of bug. The Publishing tab
// (and any field-visibility list) renders each PUBLIC_FIELDS entry via
// `tListings('field.<key>')`. When a field is added to PUBLIC_FIELDS but no
// matching `listings.field.<key>` translation exists, next-intl falls back to
// printing the raw key — e.g. the literal "listings.field.fees" leaked onto a
// live buyer-adjacent surface. This test fails the moment any PUBLIC_FIELDS
// entry is missing a label in ANY supported locale.

const LOCALES: Record<string, { listings?: { field?: Record<string, unknown> } }> = {
  en,
  'es-AR': esAR,
  'pt-BR': ptBR,
};

describe('listings.field translation coverage for PUBLIC_FIELDS', () => {
  for (const [localeName, messages] of Object.entries(LOCALES)) {
    it(`${localeName} has a listings.field.<key> label for every PUBLIC_FIELDS entry`, () => {
      const fieldBlock = messages.listings?.field ?? {};
      const missing = PUBLIC_FIELDS.filter(
        (f) => typeof fieldBlock[f] !== 'string' || fieldBlock[f] === '',
      );
      expect(missing, `missing listings.field labels in ${localeName}`).toEqual([]);
    });
  }
});
