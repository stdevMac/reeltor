import { describe, expect, it, vi } from 'vitest';
import { FakeLlmClient, type LlmClient } from '@reeltor/conversation';
import {
  buildCampaignCopyPrompt,
  fallbackCampaignCopy,
  generateCampaignCopy,
} from './campaign-copy';

const input = {
  lang: 'en-US' as const,
  template: 'just_listed' as const,
  propertyType: 'apartment',
  addressPublic: 'Palermo Soho',
  price: '$350,000',
  stats: { beds: 3, baths: 2, m2: 120 },
  amenities: ['balcony', 'pool'],
  variant: {
    id: 'recommended' as const,
    label: 'Recommended',
    visualStyle: 'warm_lifestyle' as const,
    angle: 'lifestyle_first' as const,
    targetBuyer: 'Owner-occupier',
    selectedPhotoRole: 'hero_living',
    recommendationReason: 'Balcony and pool support a lifestyle angle.',
    creative: {
      headline: 'Balcony living in Palermo',
      subheadline: 'A polished launch for buyers scrolling fast.',
      featureBadge: 'Balcony + pool',
      proofLine: '3 bd · 2 ba · 120 m²',
    },
  },
};

describe('campaign copy', () => {
  it('includes variant direction in the prompt', () => {
    const prompt = buildCampaignCopyPrompt(input);
    expect(prompt.user).toContain('warm_lifestyle');
    expect(prompt.user).toContain('Balcony living in Palermo');
    expect(prompt.responseSchema).toMatchObject({
      required: ['caption', 'hashtags', 'description', 'socialBlurb', 'emailTeaser'],
    });
  });

  it('creates deterministic fallback copy', () => {
    const out = fallbackCampaignCopy(input);
    expect(out.caption).toContain('Palermo Soho');
    expect(out.copyPack.emailTeaser).toContain('Balcony living in Palermo');
    expect(out.meta).toEqual({ fallback: true });
  });

  it('parses model JSON', async () => {
    const out = await generateCampaignCopy(
      new FakeLlmClient(
        JSON.stringify({
          caption: 'Balcony living in Palermo, ready for private tours.',
          hashtags: ['#palermo', '#realestate'],
          description: 'Bright apartment in Palermo Soho with balcony and pool.',
          socialBlurb: 'New in Palermo Soho - message me for a tour.',
          emailTeaser: 'New Palermo listing with balcony and pool.',
        }),
      ),
      input,
    );
    expect(out.caption).toContain('Palermo');
    expect(out.copyPack.socialBlurb).toContain('tour');
    expect(out.meta).toMatchObject({ fallback: false });
  });

  it('falls back without calling the model when API is unavailable', async () => {
    const complete = vi.fn(async () => {
      throw new Error('should not be called');
    });
    const llm: LlmClient = { complete };
    const out = await generateCampaignCopy(llm, {
      ...input,
      apiKeyConfigured: false,
    });
    expect(complete).not.toHaveBeenCalled();
    expect(out.caption).toContain('Palermo Soho');
    expect(out.meta).toEqual({ fallback: true });
  });

  it('propagates provider transport ambiguity when durable settlement owns the call', async () => {
    const transportLoss = new TypeError('provider response was lost');
    const llm: LlmClient = {
      complete: vi.fn(async () => Promise.reject(transportLoss)),
    };

    await expect(
      generateCampaignCopy(llm, input, { providerFailureMode: 'throw' }),
    ).rejects.toBe(transportLoss);
  });

  it('falls back on extra keys or too many hashtags', async () => {
    const out = await generateCampaignCopy(
      new FakeLlmClient(
        JSON.stringify({
          caption: 'x',
          hashtags: ['#a', '#b', '#c', '#d', '#e', '#f', '#g'],
          description: 'x',
          socialBlurb: 'x',
          emailTeaser: 'x',
          extra: 'no',
        }),
      ),
      input,
    );
    expect(out.meta).toEqual({ fallback: true });
  });

  it('does not repeat the place or price the fallback creative already states', () => {
    const creative = {
      ...input.variant.creative,
      headline: 'Nuevo en Palermo Soho',
      subheadline: 'Palermo Soho · 3 dorm. · $350,000',
    };
    const out = fallbackCampaignCopy({
      ...input,
      lang: 'es-MX',
      variant: { ...input.variant, creative },
    });
    expect(out.caption).toBe('Nuevo en Palermo Soho · $350,000. Agenda una visita conmigo.');
    expect(out.copyPack.description).toBe(
      'Nuevo en Palermo Soho. Palermo Soho · 3 dorm. · $350,000.',
    );
    expect(out.copyPack.emailTeaser).toContain('¿quieres ver los detalles?');
  });

  it('never leaks an English placeholder when the listing has no public place', () => {
    const out = fallbackCampaignCopy({
      ...input,
      lang: 'es-AR',
      addressPublic: undefined,
      variant: {
        ...input.variant,
        creative: { ...input.variant.creative, headline: 'Nueva propiedad' },
      },
    });
    expect(out.caption).toBe('Nueva propiedad · $350,000. Escribime para saber más.');
  });

  it('says the price once when it is written with a non-breaking space', () => {
    const out = fallbackCampaignCopy({
      ...input,
      lang: 'es-AR',
      price: 'US$\u00a0185.000',
      variant: {
        ...input.variant,
        creative: { ...input.variant.creative, headline: 'Nuevo precio: US$ 185.000' },
      },
    });
    expect(out.caption.match(/185\.000/g)).toHaveLength(1);
    expect(out.copyPack.description.match(/185\.000/g)).toHaveLength(1);
  });
});
