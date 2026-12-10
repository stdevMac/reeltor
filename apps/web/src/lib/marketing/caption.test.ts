import { describe, expect, it, vi } from 'vitest';
import { FakeLlmClient, type LlmClient } from '@reeltor/conversation';
import {
  buildCaptionPrompt,
  generateCaption,
  fallbackCaptionForTemplate,
  type CaptionInput,
} from './caption';

const base: CaptionInput = {
  lang: 'es-AR',
  template: 'open_house',
  propertyType: 'apartment',
  addressPublic: 'Palermo',
  price: '$450,000',
  stats: { beds: 3, baths: 2, m2: 85 },
  toneSummary: 'Cercano y profesional',
  templateInputs: { openHouseWhen: 'Sábado 15:00' },
};

describe('buildCaptionPrompt', () => {
  it('includes template-specific facts and tone', () => {
    const p = buildCaptionPrompt(base);
    expect(p.user).toContain('open_house');
    expect(p.user).toContain('Sábado 15:00');
    expect(p.user).toContain('Cercano y profesional');
  });

  it('includes dialect-specific writing rules', () => {
    expect(buildCaptionPrompt({ ...base, lang: 'es-MX' }).system).toContain(
      'Mexican Spanish',
    );
    expect(buildCaptionPrompt({ ...base, lang: 'en-GB' }).system).toContain(
      'British English',
    );
  });
});

describe('fallbackCaptionForTemplate', () => {
  it.each([
    ['just_listed', 'Recién publicado'],
    ['open_house', 'Open house'],
    ['price_improved', 'Nuevo precio'],
    ['just_sold', 'Vendida'],
    ['brand_card', 'Marketing inmobiliario'],
  ] as const)(
    'returns localized fallback for %s',
    (template, expectedText) => {
      const out = fallbackCaptionForTemplate({ ...base, template });
      expect(out.caption.length).toBeGreaterThan(20);
      expect(out.caption).toContain(expectedText);
      expect(out.hashtags).toEqual(['#inmobiliaria', '#propiedades']);
      expect(out.meta).toEqual({ fallback: true });
    },
  );

  it('uses dialect-specific fallback phrasing', () => {
    const ar = fallbackCaptionForTemplate({
      ...base,
      lang: 'es-AR',
      template: 'just_listed',
    });
    const mx = fallbackCaptionForTemplate({
      ...base,
      lang: 'es-MX',
      template: 'just_listed',
    });
    const gb = fallbackCaptionForTemplate({
      ...base,
      lang: 'en-GB',
      template: 'just_listed',
    });

    expect(ar.caption).toContain('Escribime');
    expect(mx.caption).toContain('Agenda una visita');
    expect(gb.caption).toContain('book a viewing');
  });
});

describe('generateCaption', () => {
  it('parses the model JSON into caption + hashtags', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({ caption: '¡Open house en Palermo!', hashtags: ['#palermo', '#openhouse'] }),
    );
    const out = await generateCaption(llm, base);
    expect(out.caption).toBe('¡Open house en Palermo!');
    expect(out.hashtags).toEqual(['#palermo', '#openhouse']);
  });

  it('falls back on invalid model output', async () => {
    const out = await generateCaption(new FakeLlmClient('nope'), base);
    expect(out.caption.toLowerCase()).toContain('palermo');
  });

  it('falls back when model JSON is missing required hashtags', async () => {
    const out = await generateCaption(
      new FakeLlmClient(JSON.stringify({ caption: 'Only a caption' })),
      base,
    );
    expect(out.caption.toLowerCase()).toContain('palermo');
    expect(out.meta).toEqual({ fallback: true });
  });

  it('falls back when model JSON includes extra keys or too many hashtags', async () => {
    const withExtraKey = await generateCaption(
      new FakeLlmClient(
        JSON.stringify({
          caption: 'Caption',
          hashtags: ['#a'],
          extra: 'not allowed',
        }),
      ),
      base,
    );
    const tooManyHashtags = await generateCaption(
      new FakeLlmClient(
        JSON.stringify({
          caption: 'Caption',
          hashtags: ['#a', '#b', '#c', '#d', '#e', '#f', '#g'],
        }),
      ),
      base,
    );

    expect(withExtraKey.meta).toEqual({ fallback: true });
    expect(tooManyHashtags.meta).toEqual({ fallback: true });
  });

  it('falls back quickly when api key is a placeholder', async () => {
    const complete = vi.fn(async () => {
      throw new Error('should not be called');
    });
    const throwing: LlmClient = {
      complete,
    };
    const out = await generateCaption(throwing, { ...base, apiKeyConfigured: false });
    expect(complete).not.toHaveBeenCalled();
    expect(out.caption.length).toBeGreaterThan(0);
  });
});
