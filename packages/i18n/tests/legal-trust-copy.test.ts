import { describe, expect, it } from 'vitest';
import enMessages from '../src/messages/en.json' with { type: 'json' };
import esARMessages from '../src/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '../src/messages/pt-BR.json' with { type: 'json' };

/**
 * Legal + trust copy guards for self-hosted open-source instances:
 * - Terms AI-disclosure states the assistant identifies itself as AI (never impersonates)
 * - Privacy lists optional Meta/WhatsApp sub-processor without removed SaaS vendors
 * - Legal last-updated stamp stays current
 * - Brand & support contact remain runtime-parameterized via {brand} / {supportEmail}
 */
const catalogs = [
  ['en', enMessages],
  ['es-AR', esARMessages],
  ['pt-BR', ptBRMessages],
] as const;

describe('Terms AI disclosure matches shipped behaviour', () => {
  const forbiddenImpersonation = [
    /under your name/i,
    /\ben tu nombre\b/i,
    /\bem seu nome\b/i,
  ];

  for (const [locale, messages] of catalogs) {
    it(`${locale} legal.terms.serviceBody does not claim the AI replies under the agent's name`, () => {
      const body = messages.legal.terms.serviceBody;
      for (const re of forbiddenImpersonation) {
        expect(body).not.toMatch(re);
      }
    });

    it(`${locale} legal.terms.serviceBody states the AI identifies itself`, () => {
      const body = messages.legal.terms.serviceBody.toLowerCase();
      const discloses =
        body.includes('identifies itself') ||
        body.includes('se identifica') ||
        body.includes('identifica como');
      expect(discloses).toBe(true);
    });
  }
});

describe('Privacy documents Meta/WhatsApp as optional processor without removed SaaS vendors', () => {
  for (const [locale, messages] of catalogs) {
    it(`${locale} privacy catalog includes Meta/WhatsApp entry and no Kapso/Stripe`, () => {
      const privacy = messages.legal.privacy as Record<string, string>;
      expect(privacy.thirdPartiesItemMeta?.trim().length).toBeGreaterThan(10);
      const meta = privacy.thirdPartiesItemMeta?.toLowerCase() ?? '';
      expect(meta.includes('meta') || meta.includes('whatsapp')).toBe(true);

      const allPrivacy = Object.values(privacy).join('\n');
      expect(allPrivacy).not.toMatch(/\b(kapso|stripe)\b/i);
    });
  }
});

describe('Legal last-updated stamp is current', () => {
  const EXPECTED_ISO = '2026-07-30';

  for (const [locale, messages] of catalogs) {
    it(`${locale} legal.common.lastUpdatedIso is ${EXPECTED_ISO}`, () => {
      expect(messages.legal.common.lastUpdatedIso).toBe(EXPECTED_ISO);
    });

    it(`${locale} legal.common.lastUpdated reflects ${EXPECTED_ISO}`, () => {
      const text = messages.legal.common.lastUpdated;
      expect(
        text.includes(EXPECTED_ISO) || text.includes('30/07/2026'),
      ).toBe(true);
      expect(text).not.toContain('2026-05-23');
      expect(text).not.toContain('23/05/2026');
    });
  }
});

describe('Messaging Evolution QR Meta-ToS warning is present across all locales', () => {
  for (const [locale, messages] of catalogs) {
    it(`${locale} warns explicitly about WhatsApp Terms of Service on Evolution QR`, () => {
      const tos1 = messages.messaging.channels.evolutionQr.tosWarningBody.toLowerCase();
      const tos2 = messages.settings.integrations.groups.messaging.evolutionTosWarning.toLowerCase();
      const tos3 = messages.whatsapp.channels.evolutionTosWarning.toLowerCase();
      for (const warning of [tos1, tos2, tos3]) {
        expect(warning).toContain('meta');
        expect(warning).toContain('whatsapp');
      }
    });
  }
});
