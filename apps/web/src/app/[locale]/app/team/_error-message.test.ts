import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { KNOWN_CODES } from './_error-message';

const LOCALES = ['en', 'es-AR', 'pt-BR'] as const;
const I18N_DIR = join(
  __dirname,
  '../../../../../../../packages/i18n/src/messages',
);

function teamErrors(locale: string): Record<string, string> {
  const raw = readFileSync(join(I18N_DIR, `${locale}.json`), 'utf8');
  return JSON.parse(raw).team.errors as Record<string, string>;
}

function readSource(relative: string): string {
  return readFileSync(join(__dirname, relative), 'utf8');
}

/**
 * Two failure modes this guards, both of which shipped silently before:
 *
 *  1. A code sits in KNOWN_CODES with no message in some locale, so
 *     teamErrorMessage calls t('errors.<code>') and next-intl surfaces the raw
 *     key path to the user instead of a sentence.
 *  2. A server action grows a new fail() code that nobody adds to KNOWN_CODES,
 *     so a specific, actionable failure quietly degrades to "Something went
 *     wrong."
 *
 * Neither shows up in a normal test run — the happy path never renders them.
 */
describe('team error codes are translatable', () => {
  it.each(LOCALES)('%s has a message for every known code', (locale) => {
    const messages = teamErrors(locale);
    expect(KNOWN_CODES.size).toBeGreaterThan(20); // the set still loaded
    for (const code of KNOWN_CODES) {
      expect(messages[code], `${locale}.team.errors.${code}`).toEqual(
        expect.stringMatching(/\S/),
      );
    }
  });

  it('routes every fail() code the team actions can return', () => {
    const source = readSource('./_actions.ts');
    const codes = new Set(
      [...source.matchAll(/fail\('([a-z_]+)'\)/g)].map((m) => m[1]!),
    );
    expect(codes.size).toBeGreaterThan(5); // the regex still matches something

    // Codes that intentionally resolve to the generic message. Keep this list
    // short and justified — every entry is a sentence the user does not get.
    const GENERIC_ON_PURPOSE = new Set([
      // No session: the page redirects to sign-in, so the toast is a
      // belt-and-braces path the user should not normally reach.
      'unauthorized',
      // Overloaded across two flows with opposite meanings — see the comment
      // in _error-message.ts.
      'viewer_read_only',
    ]);

    for (const code of codes) {
      if (GENERIC_ON_PURPOSE.has(code)) continue;
      expect(KNOWN_CODES.has(code), `_actions.ts fail('${code}')`).toBe(true);
    }
  });

  // owner_only is shared by four guards: inviting a manager, promoting to
  // manager, demoting a manager, and removing one. Copy scoped to one of them
  // names an operation the user did not attempt — a non-owner manager who
  // confirms Remove on a peer (member-row renders that dialog for every
  // non-self, non-owner row) is toasted about promotion and told nothing about
  // the removal they just tried.
  const REMOVAL_VERB: Record<(typeof LOCALES)[number], RegExp> = {
    en: /remove/i,
    'es-AR': /quitar|eliminar/i,
    'pt-BR': /remover|excluir/i,
  };

  it.each(LOCALES)('%s owner_only covers removal, not only promotion', (locale) => {
    expect(teamErrors(locale).owner_only).toMatch(REMOVAL_VERB[locale]);
  });

  it('translates every errors.* key the team components read directly', () => {
    // Client-side validation bypasses teamErrorMessage and calls t() itself, so
    // KNOWN_CODES does not cover these. They still have to exist.
    const en = teamErrors('en');
    let checked = 0;
    for (const file of ['./_components/company-profile-form.tsx', './_components/create-team-form.tsx']) {
      const source = readSource(file);
      for (const match of source.matchAll(/t\('errors\.([a-z_]+)'\)/g)) {
        checked += 1;
        expect(en[match[1]!], `en.team.errors.${match[1]} (${file})`).toEqual(
          expect.stringMatching(/\S/),
        );
      }
    }
    expect(checked).toBeGreaterThan(3); // the regex still matches something
  });
});
