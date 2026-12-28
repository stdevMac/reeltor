import {
  buildChatCompletionsUrl,
  isOpenRouterUrl,
  resolveVisionEndpoint,
} from './describe-inbound-media';
import type { ScrapedListing } from './types';

/**
 * Read a listing off a photographed flyer or a portal screenshot.
 *
 * Deliberately market-neutral: the prompt asks for the currency and the units
 * PRINTED ON THE IMAGE and never assumes a country. Area is normalized to m2
 * (the storage unit everywhere in this repo) when the image states ft2.
 *
 * The result is ALWAYS a draft. `needsReview` names the fields a human must
 * confirm; price and area lead that list because vision misreads them often
 * enough that a wrong price on a public listing is a real risk.
 */
export const ACCEPTED_FLYER_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export type FlyerMimeType = (typeof ACCEPTED_FLYER_MIME_TYPES)[number];

/** 8 MB. A phone photo of a flyer is 2-4 MB; a PDF export is not accepted at all. */
export const MAX_FLYER_BYTES = 8 * 1024 * 1024;

const M2_PER_SQFT = 1 / 10.7639104;

export type FlyerExtractionErrorCode =
  | 'unsupported_media_type'
  | 'image_too_large'
  | 'missing_openrouter_key'
  | 'openrouter_http_error'
  | 'openrouter_invalid_response'
  | 'openrouter_request_failed';

export class FlyerExtractionError extends Error {
  readonly code: FlyerExtractionErrorCode;
  constructor(code: FlyerExtractionErrorCode, message: string) {
    super(message);
    this.name = 'FlyerExtractionError';
    this.code = code;
  }
}

export interface ExtractListingFromImageInput {
  bytes: Uint8Array;
  mimeType: string;
  /** Test seam. Defaults to global fetch. */
  fetchImpl?: typeof fetch;
}

export interface FlyerExtraction {
  listing: ScrapedListing;
  /** Field names the agent must verify before the draft is saved. */
  needsReview: string[];
}

const PROMPT = [
  'You are reading a real estate listing flyer or a screenshot of a listing page.',
  'Return ONE JSON object and nothing else. Use null for anything not printed on the image.',
  'Never invent a value. Never infer a country, a currency or a unit that is not shown.',
  'Keys: title, address, neighborhood, propertyType, operationType, price, currency,',
  'areaM2, areaSqft, beds, baths, parkingSpots, description.',
  'propertyType is one of: apartment, house, ph, land, office, commercial, warehouse.',
  'operationType is one of: sale, rent, temporary.',
  'price is a plain number with no separators. currency is a 3 letter ISO code as printed.',
  'Fill areaM2 when the image says m2 and areaSqft when it says sq ft, never both.',
].join(' ');

const PROPERTY_TYPES = ['apartment', 'house', 'ph', 'land', 'office', 'commercial', 'warehouse'];
const OPERATION_TYPES = ['sale', 'rent', 'temporary'];

function text(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim().length > 0 ? v.replace(/\s+/g, ' ').trim() : undefined;
}

function positive(v: unknown): number | undefined {
  const n = typeof v === 'string' ? Number(v.replace(/[^\d.]/g, '')) : v;
  return typeof n === 'number' && Number.isFinite(n) && n > 0 ? n : undefined;
}

function toBase64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64');
}

/** The model sometimes wraps JSON in a fence despite response_format. */
function parseJsonObject(raw: string): Record<string, unknown> | null {
  const unfenced = raw.replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '');
  const start = unfenced.indexOf('{');
  const end = unfenced.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    const parsed: unknown = JSON.parse(unfenced.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function flyerEndpoint() {
  // FLYER_EXTRACT_MODEL stays an explicit override; otherwise use the instance LLM settings.
  const endpoint = await resolveVisionEndpoint({
    model: process.env.FLYER_EXTRACT_MODEL?.trim() || undefined,
  });
  // On OpenRouter a text-only chat model must not displace the vision default.
  if (endpoint && !endpoint.visionModelSet && isOpenRouterUrl(endpoint.baseUrl)) {
    return { ...endpoint, model: 'google/gemini-2.5-flash' };
  }
  return endpoint;
}

/** Whether a vision model is reachable at all, so callers can say so before spending budget. */
export async function isFlyerImportConfigured(): Promise<boolean> {
  return (await flyerEndpoint()) !== null;
}

export async function extractListingFromImage(
  input: ExtractListingFromImageInput,
): Promise<FlyerExtraction> {
  if (!(ACCEPTED_FLYER_MIME_TYPES as readonly string[]).includes(input.mimeType)) {
    throw new FlyerExtractionError(
      'unsupported_media_type',
      `flyer import accepts ${ACCEPTED_FLYER_MIME_TYPES.join(', ')} only`,
    );
  }
  if (input.bytes.byteLength > MAX_FLYER_BYTES) {
    throw new FlyerExtractionError('image_too_large', 'flyer image exceeds the size limit');
  }
  const endpoint = await flyerEndpoint();
  if (!endpoint) {
    throw new FlyerExtractionError(
      'missing_openrouter_key',
      'flyer import needs a vision model: set LLM_BASE_URL / LLM_API_KEY or OPENROUTER_API_KEY',
    );
  }

  const doFetch = input.fetchImpl ?? fetch;
  let res: Response;
  try {
    res = await doFetch(buildChatCompletionsUrl(endpoint.baseUrl), {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(endpoint.apiKey ? { authorization: `Bearer ${endpoint.apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(30_000),
      body: JSON.stringify({
        model: endpoint.model,
        response_format: { type: 'json_object' },
        temperature: 0,
        max_tokens: 900,
        messages: [
          { role: 'system', content: PROMPT },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Extract this listing.' },
              {
                type: 'image_url',
                image_url: {
                  url: `data:${input.mimeType};base64,${toBase64(input.bytes)}`,
                },
              },
            ],
          },
        ],
      }),
    });
  } catch (err) {
    throw new FlyerExtractionError(
      'openrouter_request_failed',
      err instanceof Error ? err.message : String(err),
    );
  }

  if (!res.ok) {
    throw new FlyerExtractionError(
      'openrouter_http_error',
      `flyer extraction failed with HTTP ${res.status}`,
    );
  }

  // A gateway can answer 200 with an HTML error page; that is a bad response, not a crash.
  const json = (await res.json().catch(() => null)) as {
    choices?: Array<{ message?: { content?: unknown } }>;
  } | null;
  const content = json?.choices?.[0]?.message?.content;
  const parsed = parseJsonObject(typeof content === 'string' ? content : '');
  if (!parsed) {
    throw new FlyerExtractionError(
      'openrouter_invalid_response',
      'the vision model did not return a JSON listing object',
    );
  }

  const price = positive(parsed.price);
  const currency = text(parsed.currency)?.toUpperCase();
  const areaM2 = positive(parsed.areaM2);
  const areaSqft = positive(parsed.areaSqft);
  const m2 = areaM2 ?? (areaSqft != null ? Math.round(areaSqft * M2_PER_SQFT * 100) / 100 : undefined);

  const propertyType = text(parsed.propertyType)?.toLowerCase();
  const operationType = text(parsed.operationType)?.toLowerCase();

  const listing: ScrapedListing = {
    source: 'flyer',
    title: text(parsed.title),
    address: text(parsed.address) ?? 'Unknown address',
    neighborhood: text(parsed.neighborhood),
    propertyType: PROPERTY_TYPES.includes(propertyType ?? '')
      ? (propertyType as ScrapedListing['propertyType'])
      : undefined,
    operationType: OPERATION_TYPES.includes(operationType ?? '')
      ? (operationType as ScrapedListing['operationType'])
      : undefined,
    priceCents: price != null ? Math.round(price * 100) : undefined,
    currency: price != null && currency && /^[A-Z]{3}$/.test(currency) ? currency : undefined,
    beds: positive(parsed.beds),
    baths: positive(parsed.baths),
    parkingSpots: positive(parsed.parkingSpots),
    m2,
    descriptionLong: text(parsed.description),
    // A flyer photo is a photo OF a listing, not a listing photo. The agent
    // uploads real photos on the confirm screen.
    photos: [],
  };

  const needsReview = (['priceCents', 'm2', 'address'] as const).filter(
    (k) => listing[k] != null && listing[k] !== 'Unknown address',
  );

  return { listing, needsReview };
}
