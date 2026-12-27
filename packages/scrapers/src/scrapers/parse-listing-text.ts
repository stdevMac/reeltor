import {
  OpenAiCompatibleClient,
  extractJsonFromText,
  isLlmConfigured,
  type LlmClient,
} from '@reeltor/conversation/llm-client';
import { M2_TO_SQFT } from '@reeltor/listings/markets';
import type { ScrapedListing } from './types';

export interface ParseListingTextOptions {
  text: string;
  locale?: string;
  /** Optional injected LLM client. Pass `null` to force deterministic $0 regex mode. */
  llm?: LlmClient | null;
}

export interface ParsedListingTextResult {
  listing: ScrapedListing;
  extractionMethod: 'llm' | 'regex';
}

const EXTRACTION_SCHEMA: Record<string, unknown> = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'address'],
  properties: {
    title: { type: 'string' },
    address: { type: 'string' },
    neighborhood: { type: ['string', 'null'] },
    priceCents: { type: ['number', 'null'] },
    currency: { type: ['string', 'null'] },
    beds: { type: ['number', 'null'] },
    baths: { type: ['number', 'null'] },
    m2: { type: ['number', 'null'] },
    operationType: { type: ['string', 'null'], enum: ['sale', 'rent', 'temporary', null] },
    propertyType: {
      type: ['string', 'null'],
      enum: ['apartment', 'house', 'land', 'commercial', null],
    },
    parkingSpots: { type: ['number', 'null'] },
    amenities: { type: 'array', items: { type: 'string' } },
    descriptionLong: { type: ['string', 'null'] },
  },
};

function parseAmount(rawNumber: string, suffix?: string): number | undefined {
  let cleaned = rawNumber.trim().replace(/\s+/g, '');
  if (!cleaned) return undefined;

  // Handle shorthand suffixes (e.g., 450k, 1.2M, 180 mil, 1,2 milhões)
  if (suffix) {
    const num = Number(cleaned.replace(/,/g, '.'));
    if (!Number.isFinite(num) || num <= 0) return undefined;
    const mult = /^(?:m|mi|million|mill[oó]n(?:es)?|milh(?:[ãa]o|[õo]es))$/i.test(suffix) ? 1_000_000 : 1_000;
    return Math.round(num * mult);
  }

  // Distinguish dot-thousands (250.000 or 1.250.000,50) vs comma-thousands (250,000.50)
  if (/^\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (/^\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?$/.test(cleaned)) {
    cleaned = cleaned.replace(/,/g, '');
  } else {
    cleaned = cleaned.replace(/,/g, '.');
  }

  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

/** Magnitude after a price: k / M, or the spelled-out word in EN, ES and PT. */
const MAGNITUDE =
  '(?:\\s*(k|m|mi|mil|thousand|million|mill[oó]n(?:es)?|milh(?:[ãa]o|[õo]es))(?![\\p{L}\\d]))?';

function extractPriceAndCurrency(
  text: string,
): { priceCents?: number; currency?: string } {
  const amount = `([\\d.,]*\\d)${MAGNITUDE}`;
  const patterns: Array<{ re: RegExp; currency: string }> = [
    { re: new RegExp(`\\b(?:USD|US\\$|U\\$S)\\s*${amount}`, 'iu'), currency: 'USD' },
    { re: new RegExp(`\\bR\\$\\s*${amount}`, 'iu'), currency: 'BRL' },
    { re: new RegExp(`\\bBRL\\s*${amount}`, 'iu'), currency: 'BRL' },
    { re: new RegExp(`\\bAED\\s*${amount}`, 'iu'), currency: 'AED' },
    { re: new RegExp(`(?:\\bEUR|€)\\s*${amount}`, 'iu'), currency: 'EUR' },
    { re: new RegExp(`(?:\\bGBP|£)\\s*${amount}`, 'iu'), currency: 'GBP' },
    { re: new RegExp(`\\bMXN\\s*\\$?\\s*${amount}`, 'iu'), currency: 'MXN' },
    { re: new RegExp(`\\bARS\\s*\\$?\\s*${amount}`, 'iu'), currency: 'ARS' },
    { re: new RegExp(`\\$\\s*${amount}\\s*(USD|ARS|MXN|BRL)?`, 'iu'), currency: 'USD' },
  ];

  for (const { re, currency } of patterns) {
    const m = text.match(re);
    if (!m?.[1]) continue;
    const value = parseAmount(m[1], m[2]);
    if (value != null) {
      const resolvedCurrency = m[3]?.toUpperCase() || currency;
      return { priceCents: Math.round(value * 100), currency: resolvedCurrency };
    }
  }
  return {};
}

function extractAreaM2(text: string): number | undefined {
  const m2Match = text.match(
    /\b(\d[\d.,]*)\s*(?:m²|m2|sqm|sq\.?\s*m|metros?\s*cuadrados?|metros?\s*quadrados?)(?![a-zA-Z0-9])/i,
  );
  if (m2Match?.[1]) {
    const val = parseAmount(m2Match[1].replace(/[.,]+$/, ''));
    if (val != null) return Math.round(val);
  }
  const sqftMatch = text.match(
    /\b(\d[\d.,]*)\s*(?:sq\.?\s*ft|sqft|square\s*feet)(?![a-zA-Z0-9])/i,
  );
  if (sqftMatch?.[1]) {
    const val = parseAmount(sqftMatch[1].replace(/[.,]+$/, ''));
    if (val != null) return Math.round(val / M2_TO_SQFT);
  }
  return undefined;
}

function extractOperationType(text: string): ScrapedListing['operationType'] {
  if (/\b(temporary|short[- ]term|temporal|temporada)\b/i.test(text)) {
    return 'temporary';
  }
  if (/\b(for rent|to rent|rental|\/mo\b|per month|alquiler|en alquiler|renta|en renta|aluguel|para alugar|loca[cç][aã]o)\b/i.test(text)) {
    return 'rent';
  }
  if (/\b(for sale|venta|en venta|venda|[àa] venda)\b/i.test(text)) {
    return 'sale';
  }
  return undefined;
}

function extractPropertyType(text: string): ScrapedListing['propertyType'] {
  if (/\b(apartment|flat|condo|loft|penthouse|studio|departamento|depto|apartamento|piso)\b/i.test(text)) {
    return 'apartment';
  }
  if (/\b(house|villa|townhouse|home|casa|chalet|sobrado)\b/i.test(text)) {
    return 'house';
  }
  if (/\b(land|lot|terreno|lote)\b/i.test(text)) return 'land';
  if (/\b(office|commercial|comercial|oficina|local|sala comercial)\b/i.test(text)) {
    return 'commercial';
  }
  return undefined;
}

function extractAmenities(text: string): string[] {
  const catalog: Array<[RegExp, string]> = [
    [/\b(pool|pileta|piscina)\b/i, 'Pool'],
    [/\b(balcony|balc[oó]n|varanda|terraza|terrace)\b/i, 'Balcony'],
    [/\b(gym|gimnasio|academia)\b/i, 'Gym'],
    [/\b(security|seguridad|portaria\s*24|seguran[cç]a)\b/i, '24h Security'],
    [/\b(bbq|grill|parrilla|churrasqueira)\b/i, 'BBQ'],
    [/\b(garden|jard[ií]n|jardim|patio)\b/i, 'Garden'],
    [/\b(elevator|ascensor|elevador)\b/i, 'Elevator'],
  ];
  return catalog.filter(([re]) => re.test(text)).map(([, label]) => label);
}

/**
 * Deterministic $0 regex parser for pasted listing text (EN / ES / PT).
 * Guarantees a 1-click $0 import path even for WAF-blocked portals and
 * instances with zero AI keys configured.
 */
export function parseListingTextRegex(rawText: string): ScrapedListing {
  const text = rawText.trim();
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const { priceCents, currency } = extractPriceAndCurrency(text);

  const bedsMatch = text.match(
    /\b(\d+)\s*(?:bed(?:room)?s?|br\b|dorm(?:itorio)?s?|rec[áa]maras?|hab(?:itaciones)?|quartos?|su[íi]tes?)\b/i,
  );
  const beds = bedsMatch ? Number(bedsMatch[1]) : undefined;

  const bathsMatch = text.match(
    /\b(\d+)\s*(?:bath(?:room)?s?|ba\b|ba[ñn]os?|banheiros?)\b/i,
  );
  const baths = bathsMatch ? Number(bathsMatch[1]) : undefined;

  const parkingMatch = text.match(
    /\b(\d+)\s*(?:parking|garage|cocheras?|vagas?|estacionamientos?)\b/i,
  );
  const parkingSpots = parkingMatch ? Number(parkingMatch[1]) : undefined;

  const m2 = extractAreaM2(text);
  const operationType = extractOperationType(text);
  const propertyType = extractPropertyType(text);
  const amenities = extractAmenities(text);

  const labeledLocation = text.match(
    /(?:location|neighborhood|neighbourhood|address|ubicaci[óo]n|barrio|direcci[óo]n|bairro|endere[çc]o)\s*[:\-]\s*([^\n.;]+)/i,
  )?.[1]?.trim();

  const inlineNeighborhood = text.match(
    /\b(?:in|en|em)\s+([A-ZÁÉÍÓÚÑÀÃÕÂÊÔÇ][A-Za-zÁÉÍÓÚÑÀÃÕÂÊÔÇáéíóúñàãõâêôç\s]{2,35})(?=[,.\n]|$)/,
  )?.[1]?.trim();

  const neighborhood = labeledLocation ?? inlineNeighborhood;
  const firstLine = lines[0]?.slice(0, 120);
  const title =
    firstLine ||
    [
      propertyType ? propertyType[0]!.toUpperCase() + propertyType.slice(1) : 'Property',
      neighborhood ? `in ${neighborhood}` : '',
    ]
      .filter(Boolean)
      .join(' ');

  const address = labeledLocation ?? firstLine ?? neighborhood ?? 'Unknown address';

  return {
    source: 'paste_text',
    title,
    address,
    neighborhood,
    propertyType,
    operationType,
    priceCents,
    currency,
    beds,
    baths,
    m2,
    parkingSpots,
    amenities: amenities.length > 0 ? amenities : undefined,
    descriptionLong: text.length > 0 ? text.slice(0, 4000) : undefined,
    photos: [],
  };
}

/**
 * Parse arbitrary pasted listing text into a `ScrapedListing`.
 * Uses `OpenAiCompatibleClient` (`role: 'extraction'`) when an LLM is
 * configured, merging with and cleanly falling back to `parseListingTextRegex`
 * ($0 deterministic extraction) whenever no model is configured or the call fails.
 */
export async function parseListingText(
  opts: ParseListingTextOptions,
): Promise<ParsedListingTextResult> {
  const regexListing = parseListingTextRegex(opts.text);
  const text = opts.text.trim();
  if (!text) {
    return { listing: regexListing, extractionMethod: 'regex' };
  }

  const client: LlmClient | null =
    opts.llm !== undefined
      ? opts.llm
      : isLlmConfigured()
        ? new OpenAiCompatibleClient({ role: 'extraction', timeoutMs: 12_000 })
        : null;

  if (!client) {
    return { listing: regexListing, extractionMethod: 'regex' };
  }

  try {
    const res = await client.complete({
      system: [
        'Extract structured real-estate listing details from pasted text.',
        'Return JSON only. Convert price to integer cents (e.g. USD 250,000 -> priceCents: 25000000, currency: "USD").',
        'Convert area to integer square meters (m2). Use null for unknown fields — never invent facts.',
      ].join(' '),
      user: text.slice(0, 8000),
      temperature: 0,
      maxTokens: 500,
      responseSchema: EXTRACTION_SCHEMA,
    });

    const parsed = JSON.parse(extractJsonFromText(res.text)) as Record<string, unknown>;
    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v) : undefined;
    const str = (v: unknown): string | undefined =>
      typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;

    const opRaw = str(parsed.operationType);
    const operationType =
      opRaw === 'sale' || opRaw === 'rent' || opRaw === 'temporary'
        ? opRaw
        : regexListing.operationType;

    const ptRaw = str(parsed.propertyType);
    const propertyType =
      ptRaw === 'apartment' || ptRaw === 'house' || ptRaw === 'land' || ptRaw === 'commercial'
        ? ptRaw
        : regexListing.propertyType;

    const amenities = Array.isArray(parsed.amenities)
      ? parsed.amenities.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : regexListing.amenities;

    return {
      listing: {
        source: 'paste_text',
        title: str(parsed.title) ?? regexListing.title,
        address: str(parsed.address) ?? regexListing.address,
        neighborhood: str(parsed.neighborhood) ?? regexListing.neighborhood,
        propertyType,
        operationType,
        priceCents: num(parsed.priceCents) ?? regexListing.priceCents,
        currency: str(parsed.currency)?.toUpperCase() ?? regexListing.currency,
        beds: num(parsed.beds) ?? regexListing.beds,
        baths: num(parsed.baths) ?? regexListing.baths,
        m2: num(parsed.m2) ?? regexListing.m2,
        parkingSpots: num(parsed.parkingSpots) ?? regexListing.parkingSpots,
        amenities: amenities && amenities.length > 0 ? amenities : undefined,
        descriptionLong: str(parsed.descriptionLong) ?? regexListing.descriptionLong,
        photos: [],
      },
      extractionMethod: 'llm',
    };
  } catch {
    return { listing: regexListing, extractionMethod: 'regex' };
  }
}
