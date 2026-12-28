import { formatAreaUnit } from '@/lib/format-area';
import type { LlmClient } from '@reeltor/conversation';
import type {
  CampaignCreativeVariant,
  CreativeBriefInput,
} from './creative-brief';
import {
  normalizePostLanguage,
  type MarketingDialect,
} from './language';

export interface CampaignCopyInput extends CreativeBriefInput {
  variant: CampaignCreativeVariant;
}

export interface CampaignCopyResult {
  caption: string;
  hashtags: string[];
  copyPack: {
    description: string;
    socialBlurb: string;
    emailTeaser: string;
  };
  meta?: { fallback: boolean; model?: string; costUsd?: number };
}

const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['caption', 'hashtags', 'description', 'socialBlurb', 'emailTeaser'],
  properties: {
    caption: { type: 'string' },
    hashtags: { type: 'array', items: { type: 'string' }, maxItems: 6 },
    description: { type: 'string' },
    socialBlurb: { type: 'string' },
    emailTeaser: { type: 'string' },
  },
} as const;

const SYSTEM: Record<MarketingDialect, string> = {
  'en-US':
    'You write grounded real-estate campaign copy in American English. Use only supplied facts. Output strict JSON.',
  'en-GB':
    'You write grounded real-estate campaign copy in British English. Use only supplied facts. Output strict JSON.',
  'es-AR':
    'Escribís copy inmobiliario en Argentine Spanish. Usá solo datos provistos. Devolvé JSON estricto.',
  'es-MX':
    'Escribes copy inmobiliario en Mexican Spanish. Usa solo datos provistos. Devuelve JSON estricto.',
  'es-ES':
    'Escribes copy inmobiliario en Spanish from Spain. Usa solo datos provistos. Devuelve JSON estricto.',
  'pt-BR':
    'Você escreve copy imobiliário em Brazilian Portuguese. Use apenas dados fornecidos. Retorne JSON estrito.',
};

export function buildCampaignCopyPrompt(input: CampaignCopyInput): {
  system: string;
  user: string;
  responseSchema: Record<string, unknown>;
} {
  const lang = normalizePostLanguage(input.lang);
  const templateFacts = Object.entries(input.templateInputs ?? {})
    .map(([key, value]) => `${key}: ${String(value)}`)
    .join('\n');
  const facts = [
    `Template: ${input.template}`,
    `Variant id: ${input.variant.id}`,
    `Visual style: ${input.variant.visualStyle}`,
    `Angle: ${input.variant.angle}`,
    `Target buyer: ${input.variant.targetBuyer}`,
    `Variant reason: ${input.variant.recommendationReason}`,
    `Headline: ${input.variant.creative.headline}`,
    `Subheadline: ${input.variant.creative.subheadline}`,
    `Feature badge: ${input.variant.creative.featureBadge}`,
    `Proof line: ${input.variant.creative.proofLine}`,
    input.propertyType && `Type: ${input.propertyType}`,
    input.addressPublic && `Area: ${input.addressPublic}`,
    input.neighborhood && `Neighborhood: ${input.neighborhood}`,
    input.price && `Price: ${input.price}`,
    input.oldPrice && `Old price: ${input.oldPrice}`,
    input.stats?.beds && `Beds: ${input.stats.beds}`,
    input.stats?.baths && `Baths: ${input.stats.baths}`,
    input.stats?.m2 && `Area: ${formatAreaUnit(input.stats.m2, input.stats.areaUnit ?? 'm2', input.lang)}`,
    input.amenities?.length && `Amenities: ${input.amenities.slice(0, 8).join(', ')}`,
    input.toneSummary && `Agent voice: ${input.toneSummary}`,
    input.agentFocus && `Agent focus: ${input.agentFocus}`,
    input.agentCity && `Agent city: ${input.agentCity}`,
    input.brandName && `Brand: ${input.brandName}`,
    templateFacts,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    system: SYSTEM[lang],
    user:
      `Write a campaign copy pack for this real-estate social creative.\n` +
      `Return caption, up to 6 localized hashtags, description, socialBlurb, and emailTeaser.\n` +
      `Keep it specific to the variant angle. Use only the supplied facts.\n\n` +
      facts,
    responseSchema: RESPONSE_SCHEMA as unknown as Record<string, unknown>,
  };
}

function langKind(input: CampaignCopyInput): 'en' | 'es' | 'pt' {
  const lang = normalizePostLanguage(input.lang);
  if (lang.startsWith('es-')) return 'es';
  if (lang === 'pt-BR') return 'pt';
  return 'en';
}

function place(input: CampaignCopyInput): string {
  return input.addressPublic ?? input.neighborhood ?? input.agentCity ?? '';
}

function fallbackCta(input: CampaignCopyInput): string {
  const lang = normalizePostLanguage(input.lang);
  switch (lang) {
    case 'pt-BR':
      return 'Fale comigo para saber mais.';
    case 'es-AR':
      return 'Escribime para saber más.';
    case 'es-MX':
      return 'Agenda una visita conmigo.';
    case 'es-ES':
      return 'Contáctame para ver los detalles.';
    case 'en-GB':
      return 'Message me to book a viewing.';
    case 'en-US':
      return 'Message me for details.';
  }
}

export function fallbackCampaignCopy(
  input: CampaignCopyInput,
): CampaignCopyResult {
  const where = place(input);
  const kind = langKind(input);
  const cta = fallbackCta(input);
  const locationWord = kind === 'pt' ? 'em' : kind === 'es' ? 'en' : 'in';
  const { subheadline } = input.variant.creative;
  // On the image a label says what it is; the text has to say it itself.
  const event = input.template !== 'open_house' ? '' : kind === 'pt' ? 'Visita aberta' : 'Open house';
  const said = input.variant.creative.headline;
  const headline =
    event && !said.toLowerCase().includes(event.toLowerCase()) ? `${event}: ${said}` : said;
  // What was asked is not what it sold for.
  const price = input.template === 'just_sold' ? undefined : input.price;
  // The fallback headline and subheadline usually carry the place, stats and
  // price already: only add what the reader has not been told yet.
  // "US$ 185.000" may be written with a non-breaking space.
  const plain = (text: string) => text.replace(/\s+/g, ' ').toLowerCase();
  const missing = (text: string, value: string | undefined) =>
    value && !plain(text).includes(plain(value)) ? value : '';
  const captionPlace = missing(headline, where);
  const captionPrice = missing(headline, price);
  const caption = `${headline}${captionPlace ? ` ${locationWord} ${captionPlace}` : ''}${captionPrice ? ` · ${captionPrice}` : ''}. ${cta}`;
  const intro = `${headline}. ${subheadline ?? ''}`.trim().replace(/[.\s]+$/, '');
  const description = `${[intro, missing(intro, where), missing(intro, price)].filter(Boolean).join(' · ')}.`;

  return {
    caption,
    hashtags:
      kind === 'pt'
        ? ['#imoveis', '#corretor']
        : kind === 'es'
          ? ['#inmobiliaria', '#propiedades']
          : ['#realestate', '#realtor'],
    copyPack: {
      description,
      socialBlurb: `${headline}${captionPrice ? ` · ${captionPrice}` : ''}. ${cta}`,
      emailTeaser:
        kind === 'pt'
          ? `${headline} - quer ver os detalhes?`
          : kind === 'es'
            ? `${headline} - ${normalizePostLanguage(input.lang) === 'es-AR' ? '¿querés' : '¿quieres'} ver los detalles?`
            : `${headline} - want the details?`,
    },
    meta: { fallback: true },
  };
}

function cleanText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
}

function parseHashtags(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter(Boolean);
}

export async function generateCampaignCopy(
  llm: LlmClient,
  input: CampaignCopyInput,
  options: { providerFailureMode?: 'fallback' | 'throw' } = {},
): Promise<CampaignCopyResult> {
  if (input.apiKeyConfigured === false) return fallbackCampaignCopy(input);
  const prompt = buildCampaignCopyPrompt(input);
  let res: Awaited<ReturnType<LlmClient['complete']>>;
  try {
    res = await llm.complete({
      system: prompt.system,
      user: prompt.user,
      temperature: 0.7,
      maxTokens: 650,
      responseSchema: prompt.responseSchema,
    });
  } catch (error) {
    if (options.providerFailureMode === 'throw') throw error;
    return fallbackCampaignCopy(input);
  }
  try {
    const parsed = JSON.parse(res.text) as Record<string, unknown>;
    const hashtags = parseHashtags(parsed.hashtags);
    const valid =
      Object.keys(parsed).length === 5 &&
      cleanText(parsed.caption) &&
      cleanText(parsed.description) &&
      cleanText(parsed.socialBlurb) &&
      cleanText(parsed.emailTeaser) &&
      hashtags.length > 0 &&
      hashtags.length <= 6;
    if (!valid) return fallbackCampaignCopy(input);

    return {
      caption: cleanText(parsed.caption),
      hashtags,
      copyPack: {
        description: cleanText(parsed.description),
        socialBlurb: cleanText(parsed.socialBlurb),
        emailTeaser: cleanText(parsed.emailTeaser),
      },
      meta: { fallback: false, model: res.model, costUsd: res.costUsd },
    };
  } catch {
    return fallbackCampaignCopy(input);
  }
}
