import { describe, expect, it } from 'vitest';
import enMessages from '../src/messages/en.json' with { type: 'json' };
import esARMessages from '../src/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '../src/messages/pt-BR.json' with { type: 'json' };

/**
 * Anti-brand-leak guard (Stage 4):
 * Self-hosted instances white-label at runtime via `PRODUCT_NAME` / `SUPPORT_EMAIL`.
 * User-facing locale catalogs must use `{brand}` / `{supportEmail}` placeholders
 * and must never leak hardcoded product/SaaS brand names, domains, personal names,
 * or removed SaaS vendor names.
 */
const FORBIDDEN_DOMAIN = ['tryrealtor', 'app'].join('.');
const FORBIDDEN_EMAIL = ['info', FORBIDDEN_DOMAIN].join('@');
const FORBIDDEN_OPS_DOMAIN = ['opsprint', 'ai'].join('.');
const FORBIDDEN_CAL_LINK = ['cal.com', 'opsprint'].join('/');
const FORBIDDEN_FOUNDER = ['Marcos', 'Maceo'].join(' ');

const FORBIDDEN_PATTERNS: ReadonlyArray<{ label: string; regex: RegExp }> = [
  { label: 'legacy SaaS domain', regex: new RegExp(FORBIDDEN_DOMAIN.replace('.', '\\.'), 'i') },
  { label: 'legacy SaaS support email', regex: new RegExp(FORBIDDEN_EMAIL.replace('.', '\\.'), 'i') },
  { label: 'legacy agency domain', regex: new RegExp(FORBIDDEN_OPS_DOMAIN.replace('.', '\\.'), 'i') },
  { label: 'legacy booking link', regex: new RegExp(FORBIDDEN_CAL_LINK.replace('.', '\\.').replace('/', '\\/'), 'i') },
  { label: 'personal founder name', regex: new RegExp(`\\b${FORBIDDEN_FOUNDER.replace(' ', '\\s+')}\\b`, 'i') },
  { label: 'hardcoded Reeltor brand', regex: /\bReeltor\b/i },
  { label: 'hardcoded Realtor brand', regex: /\bRealtor\b/i },
  { label: 'removed Kapso BSP vendor', regex: /\bKapso\b/i },
  { label: 'removed Stripe billing vendor', regex: /\bStripe\b/i },
];

function collectBrandLeaks(obj: unknown, prefix = ''): string[] {
  if (typeof obj === 'string') {
    const hits: string[] = [];
    for (const { label, regex } of FORBIDDEN_PATTERNS) {
      if (regex.test(obj)) {
        hits.push(`${prefix} [${label}] = ${JSON.stringify(obj)}`);
      }
    }
    return hits;
  }
  if (obj === null || typeof obj !== 'object') return [];
  if (Array.isArray(obj)) {
    const out: string[] = [];
    obj.forEach((value, index) => {
      const path = prefix ? `${prefix}[${index}]` : `[${index}]`;
      out.push(...collectBrandLeaks(value, path));
    });
    return out;
  }
  const out: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    out.push(...collectBrandLeaks(value, prefix ? `${prefix}.${key}` : key));
  }
  return out;
}

describe('no hardcoded brand, domain, PII, or removed SaaS vendor leaks', () => {
  const catalogs = [
    ['en', enMessages],
    ['es-AR', esARMessages],
    ['pt-BR', ptBRMessages],
  ] as const;

  for (const [locale, messages] of catalogs) {
    it(`${locale} has zero hardcoded brand/domain/PII/SaaS vendor leaks`, () => {
      expect(collectBrandLeaks(messages)).toEqual([]);
    });

    it(`${locale} parameterizes core brand surfaces with {brand} and {supportEmail}`, () => {
      expect(messages.common.brand).toBe('{brand}');
      expect(messages.common.copyright).toContain('{brand}');
      expect(messages.meta.title).toContain('{brand}');
      expect(messages.setup.welcome.title).toContain('{brand}');
      expect(messages.publicSite.poweredBy).toContain('{brand}');
      expect(messages.emails.leadArrived.signature).toBe('{brand}');
      expect(messages.legal.terms.contactBody).toContain('{supportEmail}');
      expect(messages.legal.privacy.contactBody).toContain('{supportEmail}');
    });
  }

  it('collectBrandLeaks catches leaks inside nested objects and arrays', () => {
    const fixture = {
      nested: {
        a: 'Welcome to Realtor',
        b: `Email ${FORBIDDEN_EMAIL}`,
        c: `Built by ${FORBIDDEN_FOUNDER} at ${FORBIDDEN_OPS_DOMAIN}`,
        d: ['ok {brand}', 'legacy Reeltor string'],
      },
    };
    const leaks = collectBrandLeaks(fixture);
    expect(leaks.length).toBeGreaterThanOrEqual(5);
  });
});
