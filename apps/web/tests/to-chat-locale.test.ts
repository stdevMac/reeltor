import { describe, it, expect } from 'vitest';
import { toChatLocale } from '@/lib/public-page-loaders';

describe('toChatLocale', () => {
  it('maps es-AR → es', () => expect(toChatLocale('es-AR')).toBe('es'));
  it('maps pt-BR → pt', () => expect(toChatLocale('pt-BR')).toBe('pt'));
  it('maps en → en', () => expect(toChatLocale('en')).toBe('en'));
  it('defaults unknown → es', () => expect(toChatLocale('fr')).toBe('es'));
});
