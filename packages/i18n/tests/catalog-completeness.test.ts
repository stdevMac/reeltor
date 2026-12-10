import { describe, expect, it } from 'vitest';
import enMessages from '../src/messages/en.json' with { type: 'json' };
import esARMessages from '../src/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '../src/messages/pt-BR.json' with { type: 'json' };
import {
  defaultLocale,
  getMessages,
  isLocale,
  locales,
  pickLocale,
} from '../src/index';

type Json = unknown;

function flattenKeys(obj: Json, prefix = ''): string[] {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) {
    return [prefix];
  }
  const result: string[] = [];
  for (const [key, value] of Object.entries(obj)) {
    const next = prefix ? `${prefix}.${key}` : key;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      result.push(...flattenKeys(value, next));
    } else {
      result.push(next);
    }
  }
  return result.sort();
}

describe('catalog completeness', () => {
  const enKeys = flattenKeys(enMessages);
  const esARKeys = flattenKeys(esARMessages);
  const ptBRKeys = flattenKeys(ptBRMessages);

  it('en catalog is non-empty', () => {
    expect(enKeys.length).toBeGreaterThan(10);
  });

  it('es-AR has the same keys as en', () => {
    expect(esARKeys).toEqual(enKeys);
  });

  it('pt-BR has the same keys as en', () => {
    expect(ptBRKeys).toEqual(enKeys);
  });

  it('no empty string values', () => {
    for (const [locale, messages] of [
      ['en', enMessages],
      ['es-AR', esARMessages],
      ['pt-BR', ptBRMessages],
    ] as const) {
      const visit = (obj: Json, path = ''): void => {
        if (obj === null || obj === undefined) {
          throw new Error(`${locale}: null at ${path}`);
        }
        if (typeof obj === 'string') {
          if (obj.trim().length === 0) {
            throw new Error(`${locale}: empty string at ${path}`);
          }
          return;
        }
        if (typeof obj === 'object' && !Array.isArray(obj)) {
          for (const [k, v] of Object.entries(obj)) {
            visit(v, path ? `${path}.${k}` : k);
          }
        }
      };
      expect(() => visit(messages)).not.toThrow();
    }
  });
});

describe('canonical sample listing copy', () => {
  it('names the Palermo Soho sample consistently in every locale', () => {
    expect(esARMessages.listings.sampleTitle).toBe('Propiedad de ejemplo · Palermo Soho');
    expect(enMessages.listings.sampleTitle).toBe('Sample property · Palermo Soho');
    expect(ptBRMessages.listings.sampleTitle).toBe('Imóvel de exemplo · Palermo Soho');
  });
});

describe('team.activity.former label', () => {
  it('localizes the inactive-assignee suffix in en / es-AR / pt-BR', () => {
    expect(enMessages.team.activity.former).toBe(' (former)');
    expect(esARMessages.team.activity.former).toBe(' (ex)');
    expect(ptBRMessages.team.activity.former).toBe(' (ex)');
  });

  it('keeps a leading space so it can append after a name without callers adding glue', () => {
    for (const label of [
      enMessages.team.activity.former,
      esARMessages.team.activity.former,
      ptBRMessages.team.activity.former,
    ]) {
      expect(label.startsWith(' ')).toBe(true);
      expect(label.trim().length).toBeGreaterThan(0);
    }
  });
});

describe('booking WhatsApp placeholder localization', () => {
  const AR_NUMBER = '+5491155555555';

  it('es-AR keeps the Argentine example number', () => {
    expect(esARMessages.booking.whatsappPlaceholder).toContain(AR_NUMBER);
  });

  it('en uses a +1 example, not the Argentine number', () => {
    expect(enMessages.booking.whatsappPlaceholder).not.toContain(AR_NUMBER);
    expect(enMessages.booking.whatsappPlaceholder).toContain('+1');
  });

  it('pt-BR uses a +55 example, not the Argentine number', () => {
    expect(ptBRMessages.booking.whatsappPlaceholder).not.toContain(AR_NUMBER);
    expect(ptBRMessages.booking.whatsappPlaceholder).toContain('+55');
  });

  it('phoneError example number matches the locale placeholder market', () => {
    expect(enMessages.booking.phoneError).not.toContain(AR_NUMBER);
    expect(enMessages.booking.phoneError).toContain('+1');
    expect(ptBRMessages.booking.phoneError).not.toContain(AR_NUMBER);
    expect(ptBRMessages.booking.phoneError).toContain('+55');
    expect(esARMessages.booking.phoneError).toContain(AR_NUMBER);
  });
});

describe('locales', () => {
  it('exports the three target locales in display order', () => {
    expect(locales).toEqual(['es-AR', 'en', 'pt-BR']);
  });

  it('defaultLocale is es-AR', () => {
    expect(defaultLocale).toBe('es-AR');
  });

  it('isLocale narrows correctly', () => {
    expect(isLocale('es-AR')).toBe(true);
    expect(isLocale('en')).toBe(true);
    expect(isLocale('pt-BR')).toBe(true);
    expect(isLocale('fr')).toBe(false);
    expect(isLocale(null)).toBe(false);
  });

  it('getMessages returns the right catalog', () => {
    expect(getMessages('en').common.brand).toBe('{brand}');
    expect(getMessages('es-AR').common.signIn).toBe('Iniciar sesión');
    expect(getMessages('pt-BR').common.signIn).toBe('Entrar');
  });
});

function extractPlaceholders(str: string): string[] {
  const names = new Set<string>();
  for (const m of str.matchAll(/\{(\w+)(?:\s*,|\s*\})/g)) {
    names.add(m[1]!);
  }
  return [...names].sort();
}

function flattenEntries(obj: Json, prefix = ''): Array<[string, string]> {
  if (typeof obj === 'string') return [[prefix, obj]];
  if (obj === null || typeof obj !== 'object') return [];
  if (Array.isArray(obj)) {
    return obj.flatMap((v, i) => flattenEntries(v, `${prefix}[${i}]`));
  }
  return Object.entries(obj).flatMap(([k, v]) =>
    flattenEntries(v, prefix ? `${prefix}.${k}` : k),
  );
}

describe('placeholder parity across locales', () => {
  const enEntries = new Map(flattenEntries(enMessages));

  for (const [locale, messages] of [
    ['es-AR', esARMessages],
    ['pt-BR', ptBRMessages],
  ] as const) {
    it(`${locale} preserves every ICU placeholder from en`, () => {
      const mismatches: string[] = [];
      for (const [path, val] of flattenEntries(messages)) {
        const enVal = enEntries.get(path);
        if (enVal === undefined) continue;
        const expected = extractPlaceholders(enVal);
        const actual = extractPlaceholders(val);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          mismatches.push(`${path}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
        }
      }
      expect(mismatches).toEqual([]);
    });
  }
});

describe('pickLocale', () => {
  it('picks es-AR from Spanish Accept-Language', () => {
    expect(pickLocale('es-AR,es;q=0.9,en;q=0.8')).toBe('es-AR');
    expect(pickLocale('es-ES')).toBe('es-AR');
  });

  it('picks pt-BR from Portuguese Accept-Language', () => {
    expect(pickLocale('pt-BR')).toBe('pt-BR');
    expect(pickLocale('pt-PT,pt;q=0.9')).toBe('pt-BR');
  });

  it('picks en from English Accept-Language', () => {
    expect(pickLocale('en-US,en;q=0.9')).toBe('en');
  });

  it('falls back to defaultLocale for unknown / missing', () => {
    expect(pickLocale(null)).toBe('es-AR');
    expect(pickLocale('')).toBe('es-AR');
    expect(pickLocale('fr-FR,fr;q=0.9')).toBe('es-AR');
  });
});
