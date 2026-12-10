import {
  createLlmClientAsync,
  extractJsonFromText,
  type LlmClient,
} from '@reeltor/conversation/llm-client';
import { localeToLang, type Lang } from './voiceover-i18n';

export interface MarketingCopyInput {
  address: string;
  neighborhood?: string | null;
  price?: string | null;
  operationType?: 'sale' | 'rent' | 'temporary' | null;
  beds?: number | null;
  baths?: number | null;
  m2?: number | null;
  highlights?: string[];
  agentName?: string | null;
  locale?: string | null;
  llm?: LlmClient | null;
}

export interface MarketingPosterCopy {
  headline: string;
  subheadline: string;
  caption: string;
  cta: string;
  source: 'llm' | 'template';
}

const MARKETING_COPY_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['headline', 'subheadline', 'caption', 'cta'],
  properties: {
    headline: { type: 'string' },
    subheadline: { type: 'string' },
    caption: { type: 'string' },
    cta: { type: 'string' },
  },
};

function specParts(input: MarketingCopyInput, lang: Lang): string[] {
  const parts: string[] = [];
  if (input.beds != null && input.beds > 0) {
    parts.push(
      lang === 'es'
        ? `${input.beds} dorm.`
        : lang === 'pt'
          ? `${input.beds} quartos`
          : `${input.beds} bd`,
    );
  }
  if (input.baths != null && input.baths > 0) {
    parts.push(
      lang === 'es'
        ? `${input.baths} baños`
        : lang === 'pt'
          ? `${input.baths} banh.`
          : `${input.baths} ba`,
    );
  }
  if (input.m2 != null && input.m2 > 0) {
    parts.push(`${Math.round(input.m2)} m²`);
  }
  return parts;
}

/**
 * Deterministic localized poster copy when no LLM is configured ($0.00).
 */
export function buildTemplateMarketingCopy(
  input: MarketingCopyInput,
): MarketingPosterCopy {
  const lang = localeToLang(input.locale);
  const place = (input.neighborhood || input.address || '').trim();
  const specs = specParts(input, lang).join(' · ');
  const pricePart = input.price?.trim() || '';

  if (lang === 'es') {
    const op =
      input.operationType === 'rent'
        ? 'En alquiler'
        : input.operationType === 'temporary'
          ? 'Alquiler temporal'
          : 'En venta';
    const headline = place ? `${op} en ${place}` : `${op} · Nueva propiedad`;
    const subheadline = [pricePart, specs].filter(Boolean).join(' · ') || input.address;
    const caption = [
      headline,
      subheadline,
      input.highlights?.length ? input.highlights.slice(0, 3).join(', ') : '',
      input.agentName ? `Consultá con ${input.agentName} para coordinar una visita.` : 'Consultá para coordinar una visita.',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      headline,
      subheadline,
      caption,
      cta: 'Coordinar visita',
      source: 'template',
    };
  }

  if (lang === 'pt') {
    const op =
      input.operationType === 'rent'
        ? 'Para alugar'
        : input.operationType === 'temporary'
          ? 'Temporada'
          : 'À venda';
    const headline = place ? `${op} em ${place}` : `${op} · Novo imóvel`;
    const subheadline = [pricePart, specs].filter(Boolean).join(' · ') || input.address;
    const caption = [
      headline,
      subheadline,
      input.highlights?.length ? input.highlights.slice(0, 3).join(', ') : '',
      input.agentName ? `Fale com ${input.agentName} para agendar uma visita.` : 'Entre em contato para agendar uma visita.',
    ]
      .filter(Boolean)
      .join('\n');
    return {
      headline,
      subheadline,
      caption,
      cta: 'Agendar visita',
      source: 'template',
    };
  }

  const op =
    input.operationType === 'rent'
      ? 'For Rent'
      : input.operationType === 'temporary'
        ? 'Short-Term Rental'
        : 'For Sale';
  const headline = place ? `${op} in ${place}` : `${op} · Featured Listing`;
  const subheadline = [pricePart, specs].filter(Boolean).join(' · ') || input.address;
  const caption = [
    headline,
    subheadline,
    input.highlights?.length ? input.highlights.slice(0, 3).join(', ') : '',
    input.agentName ? `Message ${input.agentName} to book a viewing.` : 'Message us to book a viewing.',
  ]
    .filter(Boolean)
    .join('\n');
  return {
    headline,
    subheadline,
    caption,
    cta: 'Book a Viewing',
    source: 'template',
  };
}

/**
 * Generate marketing poster & social caption copy via `OpenAiCompatibleClient`
 * (`role: 'marketing'`), degrading cleanly to localized deterministic template
 * copy when no LLM is configured or the provider fails.
 */
export async function generateMarketingCopy(
  input: MarketingCopyInput,
): Promise<MarketingPosterCopy> {
  const client: LlmClient | null =
    input.llm !== undefined
      ? input.llm
      : await createLlmClientAsync('marketing', { timeoutMs: 12_000 });

  if (!client) {
    return buildTemplateMarketingCopy(input);
  }

  const lang = localeToLang(input.locale);
  const langName =
    lang === 'es' ? 'Spanish (Argentina)' : lang === 'pt' ? 'Brazilian Portuguese' : 'English';

  try {
    const res = await client.complete({
      system: [
        `Write concise real-estate social poster copy in ${langName}.`,
        'Return JSON with keys: headline (<= 48 chars), subheadline (<= 70 chars), caption (2 short sentences), cta (<= 24 chars).',
        'Use ONLY facts provided. Do not invent numbers or amenities.',
      ].join(' '),
      user: JSON.stringify({
        address: input.address,
        neighborhood: input.neighborhood ?? undefined,
        price: input.price ?? undefined,
        operationType: input.operationType ?? undefined,
        beds: input.beds ?? undefined,
        baths: input.baths ?? undefined,
        m2: input.m2 ?? undefined,
        highlights: input.highlights ?? undefined,
        agentName: input.agentName ?? undefined,
      }),
      temperature: 0.4,
      maxTokens: 350,
      responseSchema: MARKETING_COPY_SCHEMA,
    });

    const parsed = JSON.parse(extractJsonFromText(res.text)) as Partial<MarketingPosterCopy>;
    if (
      typeof parsed.headline === 'string' &&
      parsed.headline.trim().length > 0 &&
      typeof parsed.caption === 'string' &&
      parsed.caption.trim().length > 0
    ) {
      const fallback = buildTemplateMarketingCopy(input);
      return {
        headline: parsed.headline.trim(),
        subheadline:
          typeof parsed.subheadline === 'string' && parsed.subheadline.trim()
            ? parsed.subheadline.trim()
            : fallback.subheadline,
        caption: parsed.caption.trim(),
        cta:
          typeof parsed.cta === 'string' && parsed.cta.trim()
            ? parsed.cta.trim()
            : fallback.cta,
        source: 'llm',
      };
    }
  } catch {
    // Fall through to deterministic template copy.
  }

  return buildTemplateMarketingCopy(input);
}
