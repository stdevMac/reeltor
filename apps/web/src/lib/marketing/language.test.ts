import { describe, expect, it } from 'vitest';
import { posterLangForDialect, resolvePostLanguage } from './language';

describe('resolvePostLanguage', () => {
  it('maps the listing market first', () => {
    expect(resolvePostLanguage('AR', 'en')).toBe('es-AR');
    expect(resolvePostLanguage('MX', 'en')).toBe('es-MX');
    expect(resolvePostLanguage('ES', 'en')).toBe('es-ES');
    expect(resolvePostLanguage('BR', 'en')).toBe('pt-BR');
    expect(resolvePostLanguage('UK', 'es-AR')).toBe('en-GB');
    expect(resolvePostLanguage('US', 'es-AR')).toBe('en-US');
  });
  it('falls back to the agent locale when no market', () => {
    expect(resolvePostLanguage(null, 'es-AR')).toBe('es-AR');
    expect(resolvePostLanguage(null, 'pt-BR')).toBe('pt-BR');
  });
  it('defaults to en-US', () => {
    expect(resolvePostLanguage(null, null)).toBe('en-US');
  });
  it('maps dialects to poster languages', () => {
    expect(posterLangForDialect('es-MX')).toBe('es');
    expect(posterLangForDialect('pt-BR')).toBe('pt');
    expect(posterLangForDialect('en-GB')).toBe('en');
  });
});
