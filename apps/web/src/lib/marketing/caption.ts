import { formatAreaUnit } from '@/lib/format-area';
import type { LlmClient } from '@reeltor/conversation';
import type { MarketingTemplate } from './model';
import {
  normalizePostLanguage,
  type MarketingDialect,
  type PostLang,
} from './language';

export interface CaptionInput {
  lang: PostLang;
  template: MarketingTemplate;
  propertyType?: string;
  addressPublic?: string;
  neighborhood?: string;
  price?: string;
  oldPrice?: string;
  stats?: { beds?: number; baths?: number; m2?: number; areaUnit?: 'm2' | 'sqft' };
  amenities?: string[];
  toneSummary?: string;
  agentFocus?: string;
  agentCity?: string;
  templateInputs?: Record<string, unknown>;
  apiKeyConfigured?: boolean;
}

export interface CaptionResult {
  caption: string;
  hashtags: string[];
  meta?: { fallback: boolean; model?: string; costUsd?: number };
}

const SYSTEM: Record<MarketingDialect, string> = {
  'en-US':
    'You write short, vivid real-estate social captions for a listing agent in American English. Use natural US real-estate terms like tour and showing. 2-3 sentences. No emoji spam. Output strict JSON.',
  'en-GB':
    'You write short, vivid real-estate social captions for a listing agent in British English. Use natural UK terms like viewing and property, not American phrasing. 2-3 sentences. No emoji spam. Output strict JSON.',
  'es-AR':
    'Escribís captions cortas y atractivas de redes para una propiedad inmobiliaria en Argentine Spanish. Usá voseo natural, tono cercano profesional y CTAs como Escribime. 2-3 oraciones. Sin abuso de emojis. Devolvé JSON estricto.',
  'es-MX':
    'Escribes captions cortas y atractivas de redes para una propiedad inmobiliaria en Mexican Spanish. Usá un tono claro, profesional y CTAs como Agenda una visita. 2-3 oraciones. Sin abuso de emojis. Devuelve JSON estricto.',
  'es-ES':
    'Escribes captions cortas y atractivas de redes para una propiedad inmobiliaria en Spanish from Spain. Usá un tono claro, profesional y CTAs como Contáctame. 2-3 oraciones. Sin abuso de emojis. Devuelve JSON estricto.',
  'pt-BR':
    'Você escreve legendas curtas e atraentes de redes sociais para um imóvel em Brazilian Portuguese. Use termos naturais para corretores e CTAs como Fale comigo. 2-3 frases. Sem excesso de emojis. Retorne JSON estrito.',
};

const RESPONSE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['caption', 'hashtags'],
  properties: {
    caption: { type: 'string' },
    hashtags: { type: 'array', items: { type: 'string' }, maxItems: 6 },
  },
} as const;

export function buildCaptionPrompt(input: CaptionInput): {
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
    input.propertyType && `Type: ${input.propertyType}`,
    input.addressPublic && `Area: ${input.addressPublic}`,
    input.neighborhood && `Neighborhood: ${input.neighborhood}`,
    input.price && `Price: ${input.price}`,
    input.oldPrice && `Old price: ${input.oldPrice}`,
    input.stats?.beds && `Beds: ${input.stats.beds}`,
    input.stats?.baths && `Baths: ${input.stats.baths}`,
    input.stats?.m2 && `Area: ${formatAreaUnit(input.stats.m2, input.stats.areaUnit ?? 'm2', input.lang)}`,
    input.amenities?.length && `Amenities: ${input.amenities.slice(0, 6).join(', ')}`,
    input.toneSummary && `Agent tone: ${input.toneSummary}`,
    input.agentFocus && `Agent focus: ${input.agentFocus}`,
    input.agentCity && `Agent city: ${input.agentCity}`,
    templateFacts,
  ]
    .filter(Boolean)
    .join('\n');

  return {
    system: SYSTEM[lang],
    user: `Write a ${input.template} caption + up to 6 localized hashtags for this real-estate marketing post.\n\n${facts}`,
    responseSchema: RESPONSE_SCHEMA as unknown as Record<string, unknown>,
  };
}

function isSpanish(lang: MarketingDialect): boolean {
  return lang.startsWith('es-');
}

function isPortuguese(lang: MarketingDialect): boolean {
  return lang === 'pt-BR';
}

function placeClause(lang: MarketingDialect, where: string): string {
  if (!where) return '';
  if (isPortuguese(lang)) return ` em ${where}`;
  if (isSpanish(lang)) return ` en ${where}`;
  return ` in ${where}`;
}

function visitCta(lang: MarketingDialect): string {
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
      return 'Message me to book a viewing.';
    case 'en-US':
      return 'Message me to schedule a tour.';
  }
}

function nextSaleCta(lang: MarketingDialect): string {
  switch (lang) {
    case 'es-AR':
      return 'Si querés preparar tu próxima venta con una estrategia clara, escribime.';
    case 'es-MX':
      return 'Si quieres preparar tu próxima venta con una estrategia clara, agenda una llamada.';
    case 'es-ES':
      return 'Si quieres preparar tu próxima venta con una estrategia clara, contáctame.';
    case 'pt-BR':
      return 'Se quer preparar sua próxima venda com estratégia, fale comigo.';
    case 'en-GB':
      return 'If you want a sharper plan for your next sale, message me.';
    case 'en-US':
      return 'If you want a sharper plan for your next sale, message me.';
  }
}

function brandCta(lang: MarketingDialect): string {
  switch (lang) {
    case 'es-AR':
      return 'Escribime y armamos el próximo movimiento.';
    case 'es-MX':
      return 'Agenda una visita y planeamos el siguiente movimiento.';
    case 'es-ES':
      return 'Contáctame y planificamos el siguiente movimiento.';
    case 'pt-BR':
      return 'Fale comigo para planejar o próximo passo.';
    case 'en-GB':
      return 'Message me to plan your next move.';
    case 'en-US':
      return 'Message me to plan your next move.';
  }
}

export function fallbackCaptionForTemplate(input: CaptionInput): CaptionResult {
  const where = input.addressPublic ?? input.neighborhood ?? input.agentCity ?? '';
  const price = input.price ? ` · ${input.price}` : '';
  const when =
    typeof input.templateInputs?.openHouseWhen === 'string'
      ? input.templateInputs.openHouseWhen
      : '';
  const lang = normalizePostLanguage(input.lang);
  const place = placeClause(lang, where);
  let caption: string;
  switch (input.template) {
    case 'just_listed':
      caption = isSpanish(lang)
        ? `Recién publicado${place}${price}. ${visitCta(lang)}`
        : isPortuguese(lang)
          ? `Recém-lançado${place}${price}. ${visitCta(lang)}`
          : `Just listed${place}${price}. ${visitCta(lang)}`;
      break;
    case 'open_house':
      caption = isSpanish(lang)
        ? `Open house${place}${when ? ` · ${when}` : ''}. ${visitCta(lang)}`
        : isPortuguese(lang)
          ? `Visita aberta${place}${when ? ` · ${when}` : ''}. ${visitCta(lang)}`
          : `Open house${place}${when ? ` · ${when}` : ''}. ${visitCta(lang)}`;
      break;
    case 'price_improved':
      caption = isSpanish(lang)
        ? `Nuevo precio${place}${price}. Si estabas esperando una oportunidad, este es el momento.`
        : isPortuguese(lang)
          ? `Novo preço${place}${price}. Se você estava esperando uma oportunidade, este é o momento.`
          : `New price${place}${price}. If you were waiting for the right moment, this is it.`;
      break;
    case 'just_sold':
      caption = isSpanish(lang)
        ? `Vendida${place}. ${nextSaleCta(lang)}`
        : isPortuguese(lang)
          ? `Vendido${place}. ${nextSaleCta(lang)}`
          : `Just sold${place}. ${nextSaleCta(lang)}`;
      break;
    case 'brand_card':
      caption = isSpanish(lang)
        ? `Marketing inmobiliario con estrategia, contenido y seguimiento. ${brandCta(lang)}`
        : isPortuguese(lang)
          ? `Marketing imobiliário com estratégia, conteúdo e acompanhamento. ${brandCta(lang)}`
          : `Real-estate marketing with strategy, content, and follow-through. ${brandCta(lang)}`;
      break;
  }
  const hashtags =
    isPortuguese(lang)
      ? ['#imoveis', '#corretor']
      : isSpanish(lang)
        ? ['#inmobiliaria', '#propiedades']
        : ['#realestate', '#realtor'];
  return { caption, hashtags, meta: { fallback: true } };
}

/** Generate a caption; never throws — falls back to a localized template. */
export async function generateCaption(
  llm: LlmClient,
  input: CaptionInput,
): Promise<CaptionResult> {
  if (input.apiKeyConfigured === false) return fallbackCaptionForTemplate(input);

  const prompt = buildCaptionPrompt(input);
  try {
    const res = await llm.complete({
      system: prompt.system,
      user: prompt.user,
      temperature: 0.7,
      maxTokens: 300,
      responseSchema: prompt.responseSchema,
    });
    const parsed = JSON.parse(res.text) as Partial<CaptionResult>;
    const keys = Object.keys(parsed);
    const hashtags = Array.isArray(parsed.hashtags)
      ? parsed.hashtags.filter((h) => typeof h === 'string')
      : null;
    if (
      typeof parsed.caption === 'string' &&
      parsed.caption.trim() &&
      hashtags &&
      hashtags.length === parsed.hashtags?.length &&
      hashtags.length <= 6 &&
      keys.length === 2 &&
      keys.every((key) => key === 'caption' || key === 'hashtags')
    ) {
      return {
        caption: parsed.caption.trim(),
        hashtags,
        meta: { fallback: false, model: res.model, costUsd: res.costUsd },
      };
    }
    return fallbackCaptionForTemplate(input);
  } catch {
    return fallbackCaptionForTemplate(input);
  }
}
