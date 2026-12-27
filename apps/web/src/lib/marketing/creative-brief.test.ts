import { describe, expect, it, vi } from 'vitest';
import { FakeLlmClient, type LlmClient } from '@reeltor/conversation';
import {
  buildCampaignCreativeBriefPrompt,
  buildCreativeBriefPrompt,
  fallbackCampaignCreativeBrief,
  fallbackCreativeBrief,
  generateCampaignCreativeBrief,
  generateCreativeBrief,
  type CreativeBriefInput,
} from './creative-brief';

const base: CreativeBriefInput = {
  lang: 'en-US',
  template: 'just_listed',
  propertyType: 'apartment',
  addressPublic: 'Palermo Soho',
  neighborhood: 'Palermo',
  price: '$350,000',
  stats: { beds: 3, baths: 2, m2: 120 },
  amenities: ['balcony', 'pool'],
  toneSummary: 'Direct, premium, local',
  agentCity: 'Buenos Aires',
};

describe('buildCreativeBriefPrompt', () => {
  it('asks for visual direction, not just copy', () => {
    const prompt = buildCreativeBriefPrompt(base);
    expect(prompt.system).toContain('creative director');
    expect(prompt.user).toContain('visualStyle');
    expect(prompt.user).toContain('fontPreset');
    expect(prompt.user).toContain('Palermo Soho');
    expect(prompt.responseSchema).toMatchObject({
      properties: {
        fontPreset: {
          enum: ['inter', 'editorial', 'modern', 'bold'],
        },
      },
    });
    expect(prompt.responseSchema).toMatchObject({
      required: [
        'visualStyle',
        'angle',
        'fontPreset',
        'headline',
        'subheadline',
        'featureBadge',
        'proofLine',
      ],
    });
  });

  it('lists every property key in required (OpenAI strict response_format)', () => {
    const single = buildCreativeBriefPrompt(base).responseSchema as {
      properties: Record<string, unknown>;
      required: string[];
    };
    expect(new Set(single.required)).toEqual(new Set(Object.keys(single.properties)));

    const campaign = buildCampaignCreativeBriefPrompt(base).responseSchema as {
      properties: {
        variants: {
          items: {
            properties: Record<string, unknown>;
            required: string[];
          };
        };
      };
    };
    const variantSchema = campaign.properties.variants.items;
    expect(new Set(variantSchema.required)).toEqual(
      new Set(Object.keys(variantSchema.properties)),
    );
    expect(variantSchema.required).toContain('fontPreset');
  });

  it('localizes the creative director rules by dialect', () => {
    expect(
      buildCreativeBriefPrompt({ ...base, lang: 'es-AR' }).system,
    ).toContain('Argentine Spanish');
    expect(
      buildCreativeBriefPrompt({ ...base, lang: 'pt-BR' }).system,
    ).toContain('Brazilian Portuguese');
  });

  it('includes brand memory preferences in campaign creative prompts', () => {
    const prompt = buildCampaignCreativeBriefPrompt({
      ...base,
      toneSummary:
        'Preferred visual style: direct_response\nPreferred CTA: Message me for a private tour',
    });

    expect(prompt.user).toContain('Agent voice/memory');
    expect(prompt.user).toContain('Preferred visual style: direct_response');
    expect(prompt.user).toContain('Preferred CTA: Message me for a private tour');
  });
});

describe('fallbackCreativeBrief', () => {
  it('creates a property-led design direction from known listing facts', () => {
    const out = fallbackCreativeBrief(base);
    expect(out.creative.visualStyle).toBe('warm_lifestyle');
    expect(out.creative.angle).toBe('lifestyle_first');
    expect(out.creative.fontPreset).toBe('inter');
    expect(out.creative.headline).toContain('Palermo Soho');
    expect(out.creative.subheadline).toContain('120 m²');
    expect(out.creative.subheadline).not.toContain('$350,000');
    expect(out.creative.proofLine).toBe('$350,000');
    expect(out.creative.featureBadge).toContain('balcony');
    expect(out.meta).toEqual({ fallback: true });
  });

  it('uses a direct-response treatment for price improvements', () => {
    const out = fallbackCreativeBrief({
      ...base,
      template: 'price_improved',
      oldPrice: '$375,000',
    });
    expect(out.creative.visualStyle).toBe('direct_response');
    expect(out.creative.fontPreset).toBe('bold');
    expect(out.creative.headline).toContain('$350,000');
    expect(out.creative.featureBadge).toContain('$375,000');
  });

  it('returns localized Spanish poster text', () => {
    const out = fallbackCreativeBrief({ ...base, lang: 'es-AR' });
    expect(out.creative.headline).toContain('Nuevo');
    expect(out.creative.headline).toContain('Palermo Soho');
    expect(out.creative.subheadline).toContain('dorm.');
  });
});

describe('generateCreativeBrief', () => {
  it('parses a strict model creative brief', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        visualStyle: 'editorial_luxury',
        angle: 'property_first',
        fontPreset: 'editorial',
        headline: 'Elevated Palermo living',
        subheadline: '3 beds, balcony, pool, and a polished social launch.',
        featureBadge: 'Balcony + pool',
        proofLine: 'Ready for private tours',
      }),
    );

    const out = await generateCreativeBrief(llm, base);

    expect(out.creative).toMatchObject({
      visualStyle: 'editorial_luxury',
      fontPreset: 'editorial',
      headline: 'Elevated Palermo living',
      featureBadge: 'Balcony + pool',
    });
    expect(out.meta).toMatchObject({ fallback: false, model: 'fake' });
  });

  it('falls back when the model invents unsupported property claims', async () => {
    const out = await generateCreativeBrief(
      new FakeLlmClient(
        JSON.stringify({
          visualStyle: 'editorial_luxury',
          angle: 'property_first',
          headline: 'Oceanfront penthouse with private beach',
          subheadline: 'A rare coastal listing.',
          featureBadge: 'Ocean views',
          proofLine: 'Private beach access',
        }),
      ),
      base,
    );

    expect(out.meta).toEqual({ fallback: true });
    expect(out.creative.headline).not.toContain('Oceanfront');
  });

  it('does not call the model when the API key is not configured', async () => {
    const complete = vi.fn(async () => {
      throw new Error('should not be called');
    });
    const llm: LlmClient = { complete };
    const out = await generateCreativeBrief(llm, {
      ...base,
      apiKeyConfigured: false,
    });
    expect(complete).not.toHaveBeenCalled();
    expect(out.creative.headline).toContain('Palermo Soho');
    expect(out.meta).toEqual({ fallback: true });
  });
});

describe('generateCampaignCreativeBrief', () => {
  it('parses three campaign variants from strict model output', async () => {
    const llm = new FakeLlmClient(
      JSON.stringify({
        recommendedVariantId: 'recommended',
        recommendationReason:
          'Warm lifestyle is strongest because balcony and pool are supplied facts.',
        variants: [
          {
            id: 'recommended',
            label: 'Recommended',
            visualStyle: 'warm_lifestyle',
            angle: 'lifestyle_first',
            fontPreset: 'inter',
            targetBuyer: 'Owner-occupier',
            selectedPhotoRole: 'hero_living',
            recommendationReason:
              'Balcony and pool support a lifestyle angle.',
            headline: 'Balcony living in Palermo',
            subheadline: 'A polished launch for buyers scrolling fast.',
            featureBadge: 'Balcony + pool',
            proofLine: '3 bd · 2 ba · 120 m²',
          },
          {
            id: 'emotional',
            label: 'More emotional',
            visualStyle: 'editorial_luxury',
            angle: 'property_first',
            fontPreset: 'editorial',
            targetBuyer: 'Lifestyle buyer',
            selectedPhotoRole: 'hero_living',
            recommendationReason:
              'Editorial framing makes the listing feel premium.',
            headline: 'A calmer way to live in Palermo',
            subheadline: 'Light, space, and a social-ready presentation.',
            featureBadge: 'Private-feeling balcony',
            proofLine: 'Palermo Soho',
          },
          {
            id: 'direct',
            label: 'More direct',
            visualStyle: 'direct_response',
            angle: 'price_first',
            fontPreset: 'bold',
            targetBuyer: 'Active buyer',
            selectedPhotoRole: 'hero_living',
            recommendationReason: 'Direct price framing reduces friction.',
            headline: 'New in Palermo',
            subheadline: '$350,000 · 3 bd · 2 ba',
            featureBadge: 'Schedule a tour',
            proofLine: '120 m²',
          },
        ],
      }),
    );

    const out = await generateCampaignCreativeBrief(llm, base);
    expect(out.variants).toHaveLength(3);
    expect(out.recommendedVariantId).toBe('recommended');
    expect(out.variants.map((variant) => variant.id)).toEqual([
      'recommended',
      'emotional',
      'direct',
    ]);
    expect(out.variants.map((variant) => variant.creative.fontPreset)).toEqual([
      'inter',
      'editorial',
      'bold',
    ]);
    expect(out.meta).toMatchObject({ fallback: false });
  });

  it('returns deterministic three-variant fallback when the model is unavailable', () => {
    const out = fallbackCampaignCreativeBrief(base);
    expect(out.variants).toHaveLength(3);
    expect(out.variants.map((variant) => variant.id)).toEqual([
      'recommended',
      'emotional',
      'direct',
    ]);
    expect(out.variants[0]?.creative.headline).toContain('Palermo Soho');
    expect(out.variants.map((variant) => variant.creative.fontPreset)).toEqual([
      'inter',
      'editorial',
      'bold',
    ]);
    expect(out.meta).toEqual({ fallback: true });
  });

  it('propagates provider transport ambiguity when durable settlement owns the call', async () => {
    const transportLoss = new TypeError('provider response was lost');
    const llm = { complete: vi.fn(async () => Promise.reject(transportLoss)) };

    await expect(
      generateCampaignCreativeBrief(llm, base, {
        providerFailureMode: 'throw',
      }),
    ).rejects.toBe(transportLoss);
  });

  it('falls back when any variant invents unsupported claims', async () => {
    const out = await generateCampaignCreativeBrief(
      new FakeLlmClient(
        JSON.stringify({
          recommendedVariantId: 'recommended',
          recommendationReason: 'Bad claim',
          variants: [
            {
              id: 'recommended',
              label: 'Recommended',
              visualStyle: 'warm_lifestyle',
              angle: 'lifestyle_first',
              targetBuyer: 'Luxury buyer',
              selectedPhotoRole: 'hero_living',
              recommendationReason: 'Invented view.',
              headline: 'Oceanfront Palermo penthouse',
              subheadline: 'Private beach access.',
              featureBadge: 'Ocean views',
              proofLine: 'Private beach',
            },
            {
              id: 'emotional',
              label: 'More emotional',
              visualStyle: 'editorial_luxury',
              angle: 'property_first',
              targetBuyer: 'Buyer',
              selectedPhotoRole: 'hero_living',
              recommendationReason: 'Fallback should replace this whole set.',
              headline: 'Home in Palermo',
              subheadline: 'Known facts only.',
              featureBadge: 'Balcony',
              proofLine: '120 m²',
            },
            {
              id: 'direct',
              label: 'More direct',
              visualStyle: 'direct_response',
              angle: 'price_first',
              targetBuyer: 'Buyer',
              selectedPhotoRole: 'hero_living',
              recommendationReason: 'Fallback should replace this whole set.',
              headline: '$350,000',
              subheadline: 'Known facts only.',
              featureBadge: 'Tour',
              proofLine: '120 m²',
            },
          ],
        }),
      ),
      base,
    );
    expect(out.meta).toEqual({ fallback: true });
    expect(out.variants[0]?.creative.headline).not.toContain('Oceanfront');
  });
});
