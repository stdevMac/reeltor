import type { LlmClient } from '@reeltor/conversation';
import {
  normalizePostLanguage,
  type MarketingDialect,
  type PostLang,
} from './language';

export interface CopyPackInput {
  lang: PostLang;
  propertyType?: string;
  addressPublic?: string;
  neighborhood?: string;
  price?: string;
  stats?: { beds?: number; baths?: number; m2?: number };
  amenities?: string[];
  toneSummary?: string;
  agentCity?: string;
  apiKeyConfigured?: boolean;
}

export interface CopyPackResult {
  description: string;
  socialBlurb: string;
  emailTeaser: string;
  meta?: { fallback: boolean; model?: string; costUsd?: number };
}

const SYSTEM: Record<MarketingDialect, string> = {
  'en-US':
    'You write real-estate listing copy for an agent in American English. Use natural US terms like tour and showing. Produce three pieces: a polished portal/MLS description (3-5 sentences), a short WhatsApp/social blurb (1-2 sentences), and a one-line email teaser. No emoji spam. Output strict JSON.',
  'en-GB':
    'You write real-estate listing copy for an agent in British English. Use natural UK terms like viewing and property. Produce three pieces: a polished portal description (3-5 sentences), a short WhatsApp/social blurb (1-2 sentences), and a one-line email teaser. No emoji spam. Output strict JSON.',
  'es-AR':
    'Escribís textos inmobiliarios para un agente en Argentine Spanish. Usá voseo natural, tono cercano profesional y CTAs como Escribime. Producí tres piezas: una descripción para portal/MLS (3-5 oraciones), un blurb corto para WhatsApp/redes (1-2 oraciones) y un teaser de email de una línea. Sin abuso de emojis. Devolvé JSON estricto.',
  'es-MX':
    'Escribes textos inmobiliarios para un agente en Mexican Spanish. Usá un tono claro, profesional y CTAs como Agenda una visita. Produce tres piezas: una descripción para portal/MLS (3-5 oraciones), un blurb corto para WhatsApp/redes (1-2 oraciones) y un teaser de email de una línea. Sin abuso de emojis. Devuelve JSON estricto.',
  'es-ES':
    'Escribes textos inmobiliarios para un agente en Spanish from Spain. Usá un tono claro, profesional y CTAs como Contáctame. Produce tres piezas: una descripción para portal inmobiliario (3-5 oraciones), un blurb corto para WhatsApp/redes (1-2 oraciones) y un teaser de email de una línea. Sin abuso de emojis. Devuelve JSON estricto.',
  'pt-BR':
    'Você escreve textos imobiliários para um corretor em Brazilian Portuguese. Use termos naturais para corretores e CTAs como Fale comigo. Produza três peças: uma descrição para portal/MLS (3-5 frases), um blurb curto para WhatsApp/redes (1-2 frases) e um teaser de e-mail de uma linha. Sem excesso de emojis. Retorne JSON estrito.',
};

const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['description', 'socialBlurb', 'emailTeaser'],
  properties: {
    description: { type: 'string' },
    socialBlurb: { type: 'string' },
    emailTeaser: { type: 'string' },
  },
} as const;

const COPY_FIELDS = ['description', 'socialBlurb', 'emailTeaser'] as const;

export function buildCopyPackPrompt(input: CopyPackInput): {
  system: string;
  user: string;
  responseSchema: Record<string, unknown>;
} {
  const lang = normalizePostLanguage(input.lang);
  const facts = [
    input.propertyType && `Type: ${input.propertyType}`,
    input.addressPublic && `Area: ${input.addressPublic}`,
    input.neighborhood && `Neighborhood: ${input.neighborhood}`,
    input.price && `Price: ${input.price}`,
    input.stats?.beds && `Beds: ${input.stats.beds}`,
    input.stats?.baths && `Baths: ${input.stats.baths}`,
    input.stats?.m2 && `Area m2: ${input.stats.m2}`,
    input.amenities?.length && `Amenities: ${input.amenities.slice(0, 8).join(', ')}`,
    input.toneSummary && `Agent tone: ${input.toneSummary}`,
    input.agentCity && `Agent city: ${input.agentCity}`,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    system: SYSTEM[lang],
    user: `Write a real-estate copy pack (description, socialBlurb, emailTeaser) for this listing.\n\n${facts}`,
    responseSchema: RESPONSE_SCHEMA as unknown as Record<string, unknown>,
  };
}

function cap(s: string): string {
  return s ? s.charAt(0).toUpperCase() + s.slice(1) : s;
}

function isSpanish(lang: MarketingDialect): boolean {
  return lang.startsWith('es-');
}

function isPortuguese(lang: MarketingDialect): boolean {
  return lang === 'pt-BR';
}

function placePhrase(lang: MarketingDialect, where: string): string {
  if (!where) return '';
  if (isPortuguese(lang)) return `em ${where} `;
  if (isSpanish(lang)) return `en ${where} `;
  return `in ${where} `;
}

function shortPlacePhrase(lang: MarketingDialect, where: string): string {
  if (!where) return '';
  if (isPortuguese(lang)) return ` em ${where}`;
  if (isSpanish(lang)) return ` en ${where}`;
  return ` in ${where}`;
}

function salesCta(lang: MarketingDialect): string {
  switch (lang) {
    case 'es-AR':
      return 'Escribime para coordinar una visita.';
    case 'es-MX':
      return 'Agenda una visita conmigo.';
    case 'es-ES':
      return 'Contáctame para coordinar una visita.';
    case 'pt-BR':
      return 'Fale comigo para agendar uma visita.';
    case 'en-GB':
      return 'Book a viewing with me.';
    case 'en-US':
      return 'Message me to schedule a tour.';
  }
}

export function fallbackCopyPack(input: CopyPackInput): CopyPackResult {
  const where = input.addressPublic ?? input.neighborhood ?? input.agentCity ?? '';
  const price = input.price ? ` ${input.price}` : '';
  const type = input.propertyType ?? '';
  const beds = input.stats?.beds;
  const lang = normalizePostLanguage(input.lang);

  let description: string;
  let socialBlurb: string;
  let emailTeaser: string;

  if (isSpanish(lang)) {
    description = `${type ? `${cap(type)} ` : 'Propiedad '}${placePhrase(lang, where)}en venta${price ? ` por${price}` : ''}.${beds ? ` ${beds} ambientes.` : ''} Excelente oportunidad con muy buena ubicación y terminaciones de calidad. ${salesCta(lang)}`;
    socialBlurb = `${cap(type || 'Propiedad')}${shortPlacePhrase(lang, where)}${price ? ` ·${price}` : ''}. ${salesCta(lang)}`;
    emailTeaser = `Nueva propiedad${shortPlacePhrase(lang, where)}${price ? ` desde${price}` : ''}: ¿te muestro más?`;
  } else if (isPortuguese(lang)) {
    description = `${type ? `${cap(type)} ` : 'Imóvel '}${placePhrase(lang, where)}à venda${price ? ` por${price}` : ''}.${beds ? ` ${beds} dormitórios.` : ''} Ótima oportunidade com excelente localização e acabamento de qualidade. ${salesCta(lang)}`;
    socialBlurb = `${cap(type || 'Imóvel')}${shortPlacePhrase(lang, where)}${price ? ` ·${price}` : ''}. ${salesCta(lang)}`;
    emailTeaser = `Novo imóvel${shortPlacePhrase(lang, where)}${price ? ` a partir de${price}` : ''}, quer ver mais?`;
  } else {
    description = `${type ? `${cap(type)} ` : 'Property '}${placePhrase(lang, where)}for sale${price ? ` at${price}` : ''}.${beds ? ` ${beds} bed${beds === 1 ? '' : 's'}.` : ''} A great opportunity in a prime location with quality finishes. ${salesCta(lang)}`;
    socialBlurb = `${cap(type || 'Property')}${shortPlacePhrase(lang, where)}${price ? ` ·${price}` : ''}. ${salesCta(lang)}`;
    emailTeaser = `New listing${where ? ` in ${where}` : ''}${price ? ` from${price}` : ''}, want to see more?`;
  }

  return { description, socialBlurb, emailTeaser, meta: { fallback: true } };
}

/** Generate a copy pack; never throws — falls back to a localized template. */
export async function generateCopyPack(
  llm: LlmClient,
  input: CopyPackInput,
): Promise<CopyPackResult> {
  if (input.apiKeyConfigured === false) return fallbackCopyPack(input);

  const prompt = buildCopyPackPrompt(input);
  try {
    const res = await llm.complete({
      system: prompt.system,
      user: prompt.user,
      temperature: 0.7,
      maxTokens: 600,
      responseSchema: prompt.responseSchema,
    });
    const parsed = JSON.parse(res.text) as Partial<CopyPackResult>;
    const keys = Object.keys(parsed);
    const valid =
      keys.length === COPY_FIELDS.length &&
      COPY_FIELDS.every(
        (field) =>
          typeof parsed[field] === 'string' && (parsed[field] as string).trim(),
      );
    if (valid) {
      return {
        description: parsed.description!.trim(),
        socialBlurb: parsed.socialBlurb!.trim(),
        emailTeaser: parsed.emailTeaser!.trim(),
        meta: { fallback: false, model: res.model, costUsd: res.costUsd },
      };
    }
    return fallbackCopyPack(input);
  } catch {
    return fallbackCopyPack(input);
  }
}
