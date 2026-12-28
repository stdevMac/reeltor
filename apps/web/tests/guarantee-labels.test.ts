import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getQualificationSchema } from '@reeltor/listings';
import en from '@reeltor/i18n/messages/en.json';
import es from '@reeltor/i18n/messages/es-AR.json';
import pt from '@reeltor/i18n/messages/pt-BR.json';

it('names every guarantee that a market suggests', () => {
  const editor = readFileSync(new URL('../src/app/[locale]/app/listings/[id]/page.tsx', import.meta.url), 'utf8');
  const keys = new Set(
    (['AR', 'BR', 'US', 'MX', 'AE', 'ES'] as const).flatMap((m) => getQualificationSchema(m as never).rental.suggestedGuarantees),
  );
  expect(keys.size).toBeGreaterThan(8);
  for (const key of keys) {
    for (const catalog of [en, es, pt]) {
      expect((catalog.settings.rentals as Record<string, string>)[key], key).toBeTruthy();
    }
    expect(editor).toContain(`${key}: tEditor(`);
  }
});
