import { describe, expect, it, vi } from 'vitest';
import {
  buildCopyPackPrompt,
  fallbackCopyPack,
  generateCopyPack,
  type CopyPackInput,
} from './copy';
import { FakeLlmClient, type LlmClient } from '@reeltor/conversation';

const base: CopyPackInput = {
  lang: 'es-AR',
  propertyType: 'departamento',
  addressPublic: 'Palermo',
  neighborhood: 'Palermo',
  price: '$450,000',
  stats: { beds: 3, baths: 2, m2: 85 },
  amenities: ['balcón', 'pileta'],
  toneSummary: 'Cercano y profesional',
  agentCity: 'Buenos Aires',
};

describe('buildCopyPackPrompt', () => {
  it('includes listing facts and agent tone', () => {
    const p = buildCopyPackPrompt(base);
    expect(p.user).toContain('Palermo');
    expect(p.user).toContain('$450,000');
    expect(p.user).toContain('Cercano y profesional');
    expect(p.responseSchema).toMatchObject({
      required: ['description', 'socialBlurb', 'emailTeaser'],
    });
  });

  it('includes dialect-specific copy rules', () => {
    expect(buildCopyPackPrompt({ ...base, lang: 'es-ES' }).system).toContain(
      'Spanish from Spain',
    );
    expect(buildCopyPackPrompt({ ...base, lang: 'pt-BR' }).system).toContain(
      'Brazilian Portuguese',
    );
  });
});

describe('fallbackCopyPack', () => {
  it.each([
    ['es-AR', 'Escribime'],
    ['es-MX', 'Agenda una visita'],
    ['pt-BR', 'Fale comigo'],
    ['en-US', 'Message me'],
    ['en-GB', 'Book a viewing'],
  ] as const)('returns a localized 3-field pack for %s', (lang, marker) => {
    const out = fallbackCopyPack({ ...base, lang });
    expect(out.description.length).toBeGreaterThan(40);
    expect(out.socialBlurb.length).toBeGreaterThan(10);
    expect(out.emailTeaser.length).toBeGreaterThan(5);
    expect(out.description).toContain(marker);
    expect(out.meta).toEqual({ fallback: true });
  });

  it('omits price/where cleanly when absent', () => {
    const out = fallbackCopyPack({ lang: 'en' });
    expect(out.description).not.toContain('undefined');
    expect(out.socialBlurb).not.toContain('undefined');
    expect(out.emailTeaser).not.toContain('undefined');
  });
});

describe('generateCopyPack', () => {
  it('parses model JSON into the three fields', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        description: 'Bright 3-bed in Palermo with quality finishes.',
        socialBlurb: 'Just listed in Palermo — DM me.',
        emailTeaser: 'New in Palermo — want a tour?',
      }),
    );
    const out = await generateCopyPack(llm, { ...base, lang: 'en' });
    expect(out.description).toContain('Palermo');
    expect(out.socialBlurb).toContain('Palermo');
    expect(out.emailTeaser).toContain('Palermo');
    expect(out.meta).toMatchObject({ fallback: false });
  });

  it('falls back on invalid JSON', async () => {
    const out = await generateCopyPack(new FakeLlmClient('not json'), base);
    expect(out.description).toContain('Escribime');
    expect(out.meta).toEqual({ fallback: true });
  });

  it('falls back when a required field is missing or blank', async () => {
    const missing = await generateCopyPack(
      new FakeLlmClient(JSON.stringify({ description: 'x', socialBlurb: 'y' })),
      base,
    );
    const blank = await generateCopyPack(
      new FakeLlmClient(
        JSON.stringify({ description: 'x', socialBlurb: '  ', emailTeaser: 'z' }),
      ),
      base,
    );
    expect(missing.meta).toEqual({ fallback: true });
    expect(blank.meta).toEqual({ fallback: true });
  });

  it('falls back when the model returns extra keys', async () => {
    const out = await generateCopyPack(
      new FakeLlmClient(
        JSON.stringify({
          description: 'a',
          socialBlurb: 'b',
          emailTeaser: 'c',
          extra: 'nope',
        }),
      ),
      base,
    );
    expect(out.meta).toEqual({ fallback: true });
  });

  it('does not call the model when apiKeyConfigured is false', async () => {
    const complete = vi.fn(async () => {
      throw new Error('should not be called');
    });
    const throwing: LlmClient = { complete };
    const out = await generateCopyPack(throwing, { ...base, apiKeyConfigured: false });
    expect(complete).not.toHaveBeenCalled();
    expect(out.meta).toEqual({ fallback: true });
  });
});
