import { describesHome, findStreet, headingWithoutStreet, isStreet, withoutSentence, withoutStreet } from './pasted-address';
import { readFees } from './pasted-fees';
import {
  OpenAiCompatibleClient,
  extractJsonFromText,
  isLlmConfigured,
  type LlmClient,
} from '@reeltor/conversation/llm-client';
import { inferOperationType } from './operation-type';
import { normalizeListing } from './normalize-listing';
import { numberComesFirst, isOfferedArea, readAreaM2, readPrice, type Mark } from './pasted-amounts';
import { inferPropertyType } from './property-type';
import type { ScrapedListing } from './types';

export interface ParseListingTextOptions {
  text: string;
  locale?: string;
  /** Workspace market: it says which currency a bare "$" is. */
  market?: string | null;
  /** Optional injected LLM client. Pass `null` to force deterministic $0 regex mode. */
  llm?: LlmClient | null;
}

export interface ParsedListingTextResult {
  listing: ScrapedListing;
  extractionMethod: 'llm' | 'regex';
}

const PROPERTY_TYPES = ['apartment', 'house', 'ph', 'land', 'office', 'commercial', 'warehouse'] as const;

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
      enum: [...PROPERTY_TYPES, null],
    },
    parkingSpots: { type: ['number', 'null'] },
    amenities: { type: 'array', items: { type: 'string' } },
    descriptionLong: { type: ['string', 'null'] },
  },
};

/** Markets that write their own currency as a bare "$". */
const DOLLAR_SIGN: Record<string, string> = {
  AR: 'ARS',
  MX: 'MXN',
  US: 'USD',
  CO: 'COP',
  CL: 'CLP',
  UY: 'UYU',
};
const ENGLISH = /(?<!\p{L})(?:for|with|and|the|sale|rent|house|home|apartment|bed(?:room)?s?|bath(?:room)?s?)(?!\p{L})/giu;
const SPANISH = /(?<!\p{L})(?:de|en|con|y|la|el|venta|vendo|alquiler|alquilo|renta|rento|casa|depto|departamento|ba[ñn]os?)(?!\p{L})/giu;

/**
 * Which currency a bare "$" is: the market's own. Undefined leaves the choice
 * to the form, as for English text in Argentina or Mexico, where agents also
 * quote foreigners in US dollars. Places named in the text say nothing: they
 * are street names as often as countries.
 */
function dollarSignCurrency(text: string, market?: string | null): string | undefined {
  const count = (words: RegExp) => text.match(words)?.length ?? 0;
  if ((market === 'AR' || market === 'MX') && count(ENGLISH) > count(SPANISH)) return undefined;
  return market ? DOLLAR_SIGN[market] : undefined;
}

function resolveCurrency(mark: Mark, text: string, market?: string | null): string | undefined {
  if (mark === '$') return dollarSignCurrency(text, market);
  if (mark === '?$') return undefined;
  if (mark !== 'pesos') return mark;
  const own = market ? DOLLAR_SIGN[market] : undefined;
  return own === 'USD' ? undefined : own;
}

/**
 * How many the text counts: "Baños: 2", "2 baños", "garaje para 2 autos".
 * "2.5 baths" and "2 1/2 baños" keep their half; see `extractCount`.
 */
function countWithHalves(text: string, names: string): number | undefined {
  const labelled = new RegExp(
    `(?:(?<!\\p{L}|\\d[^\\S\\n]*)|(?<=\\p{L}:[^\\S\\n]*\\d{1,2}(?:[.,]\\d)?[^\\S\\n]+))(?:${names})(?:[^\\S\\n]*:|[^\\S\\n]+(?:para|for))[^\\S\\n]*(\\d{1,2})([.,]\\d|\\s?½|\\s1/2)?(?!\\d|[^\\S\\n]*(?:m[²2]|mts?|sq|ft)(?![\\p{L}. ]*:))`,
    'iu',
  );
  const counted = new RegExp(
    // Not the 4 of "Bedrooms 4 Bathrooms 2.5".
    `(?<![\\p{L}\\d.,$€£]|\\d/|[$€£][^\\S\\n])(?<!(?<!\\p{L}|\\d[^\\S\\n-]*)(?:bed(?:room)?s?|dormitorios|rec[aá]maras|habitaciones|quartos)[^\\S\\n]+(?=\\d{1,2}[^\\S\\n]+\\p{L}+[^\\S\\n]+\\d+(?:[.,]\\d+)?[^\\S\\n]*(?:$|\\n|[|,;])))(\\d{1,2})([.,]\\d|\\s?½|\\s1/2)?(?:[^\\S\\n]|-)*(?:(?:double|full|covered|amplios|amplias)\\s+)?(?:${names})(?!\\p{L}|[^\\S\\n]*:(?=\\s*\\d)(?!\\s*\\d+(?:[.,]\\d+)?\\s*(?:m|x|×|por(?!\\p{L}))))`,
    'iu',
  );
  // "Beds 5 |", with nothing after the number that it could count.
  const bare = new RegExp(`(?<!\\p{L}|\\d[^\\S\\n]*)(?:${names})[^\\S\\n]+(\\d{1,2})([.,]\\d|\\s?½|\\s1/2)?(?=[^\\S\\n]*(?:[|·•;,\\n]|\\.(?!\\d)|$))`, 'iu');
  const m = text.match(labelled) ?? text.match(counted) ?? text.match(bare);
  return m ? Number(m[1]) + half(m[2]) : stackedCount(text, names);
}
/** Of "2.5", "2 ½" and "2 1/2". "3.1 baths" is three and one half bath: 3 is what we know. */
const half = (fraction: string | undefined): number =>
  fraction && /[.,]5|½|1\/2/.test(fraction) ? 0.5 : 0;

/** Whole ones: bedrooms and parking. */
function extractCount(text: string, names: string): number | undefined {
  const n = countWithHalves(text, names);
  return n == null ? undefined : Math.floor(n);
}

const COUNTED =
  'bed(?:room)?s?|bath(?:room)?s?|dorms?|br|ba|wc|(?:car )?(?:parking|garages?)|dormit[oó]rios?|rec[aá]maras?|habitaci[oó]n(?:es)?|quartos?|ba[nñ]os?|banheiros?|cocheras?|garajes?|garagem|vagas?|estacionamientos?|su[ií]tes?';
const LABEL = `(?:${COUNTED}|ambientes?|sq\\.?[^\\S\\n]?ft\\.?|square feet|size|living area|area|[aá]rea|superficie|surface|lot size)`;
/** "Sq Ft 1500" after the 2 of "Baths 2" belongs to the 1500. */
const UNIT = '(?:[^\\S\\n]*(?:m²|m2|sq\\.?[^\\S\\n]?ft)(?!\\p{L}|[^\\S\\n]+\\d))';
/** A garage at the end may stand without a number: "Beds 3 Baths 2 Garage". */
const LABEL_BUT_PARKING = `(?!(?:garages?|parking|cocheras?|garajes?|garagem|estacionamientos?)[^\\S\\n]*(?:$|\\n|[,.;|]))(?:(?:full|half|medios?)[^\\S\\n]+)?${LABEL}`;
const LABEL_FIRST_LINE = new RegExp(
  `(?<!\\p{L}|\\d[^\\S\\n-]*)(?:(?:(?:${COUNTED})[^\\S\\n]+(?:1?\\d|20)(?:[.,]\\d)?(?![\\d.,]*\\d|[^\\S\\n]*(?:m²|m2|mts?[²2]?)(?!\\p{L})|${UNIT})|(?!(?:${COUNTED})[^\\S\\n])${LABEL}[^\\S\\n]+\\d[\\d.,]*${UNIT}?)(?:[^\\S\\n]+|(?=$|\\n))){2,}(?!${LABEL_BUT_PARKING})`,
  'giu',
);
/** "Sq Ft: 1500" */
const UNIT_FIRST = /(?<![\p{L}\d][^\S\n]*)(?:sq\.?[^\S\n]?ft\.?|square feet):?[^\S\n]+(\d[\d.,]*\d{2})(?![\d.,]*\d)/iu;
const LABEL_LINE = new RegExp(`^${LABEL}$`, 'iu');

/**
 * "Bedrooms 4 Bathrooms 3 Garage 2", and the same down a column, name each
 * number before it: written out as "Bedrooms: 4", or the 4 reads as the baths.
 */
function labelsBeforeNumbers(text: string): string {
  const inLine = text.replace(LABEL_FIRST_LINE, (run) =>
    run.replace(new RegExp(`(${LABEL})[^\\S\\n]+(\\d[\\d.,]*${UNIT}?)`, 'giu'), '$1: $2,'),
  );
  const lines = inLine.split('\n').map((l) => l.trim()).filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const pairs: string[] = [];
    const before = lines[i - 1] ?? '';
    const isUnit = /^sq/i.test(lines[i]!) && /^\d[\d.,]*$/.test(before);
    if (!isUnit && !/^\d{1,2}(?:[.,]\d)?$/.test(before)) {
      let at = i;
      while (LABEL_LINE.test(lines[at] ?? '') && /^\d/.test(lines[at + 1] ?? '')) {
        pairs.push(`${lines[at]}: ${lines[at + 1]}`);
        at += 2;
      }
    }
    if (pairs.length < 2) {
      out.push(lines[i]!);
      continue;
    }
    out.push(...pairs);
    i += pairs.length * 2 - 1;
  }
  return out.join('\n');
}

/** "Bedrooms" and "3" on lines of their own, in whichever order the page has them. */
function stackedCount(text: string, names: string): number | undefined {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const label = new RegExp(`(?:^|[|·•;]\\s*|\\.\\s+)(?:${names})$`, 'iu');
  const at = lines.findIndex((l) => label.test(l));
  if (at < 0) return undefined;
  const number = (l: string | undefined) => {
    const m = l?.match(/^(\d{1,2})([.,]\d)?(?=$|\s*[|·•;.])/);
    return m ? Number(m[1]) + half(m[2]) : undefined;
  };
  const above = /^\d{1,2}(?:[.,]\d)?$/.test(lines[at - 1] ?? '') ? number(lines[at - 1]) : undefined;
  const below = number(lines[at + 1]);
  if (above == null || below == null) return below ?? above;
  // Numbers on both sides: the start of the column shows which goes with which.
  return numberComesFirst(lines, at - 1) ? above : below;
}

/** What follows a label, up to the end of the line, the sentence or the next label. */
function valueAfter(text: string, names: string): string | undefined {
  const rest = text.match(new RegExp(`(?:${names})[^\\S\\n]*([^\\n;|•]+)`, 'iu'))?.[1]?.slice(0, 500);
  // Not every full stop ends the sentence: "Av. Corrientes", "Col. Del Valle".
  const end = rest?.search(
    /(?<=\p{L}{4}|\p{Lu}{2}|\d)(?<!(?<!\p{L})(?:[Aa]vda|[Gg]ral|[Cc]tra|[Bb]lvd|[Pp]rof|[Pp]res|[Ee]str|[Tt]rav|[Cc]alz))\.(?=\s|$)|\s+\p{Lu}\p{L}+:|[\s,–-]+(?:[$€£]|(?:USD|U\$S|US\$|R\$|AED|MXN|ARS|EUR)[^\S\n]*\d)/u,
  );
  return (end != null && end >= 0 ? rest!.slice(0, end) : rest)?.replace(/^[*_\s]+|[*_\s]+$/g, '') || undefined;
}

function labelled(text: string, names: string): string | undefined {
  return valueAfter(text, `(?<!\\p{L})(?:${names})[^\\S\\n]*[:\\-]`);
}

/** Never a name by itself: "St. Augustine", "Col. Roma Norte", "Port St. Lucie". */
const PLACE_ABBREVIATION =
  '(?:Ste?|Ft|Mt|Dr|Sta|Sto|Cd|Col|Fracc?|Urb|Bo|Res|Resid|Cond|Pto|Pta|Pque|Pq|Vl|Jd|Jdim|Cj|Conj)';
const PLACE_LINK = '(?:(?:de|del|la|las|los|el|da|do|dos|das|of|the)[^\\S\\n]+)*';
const PLACE_WORD = `(?:${PLACE_ABBREVIATION}(?:\\.[^\\S\\n]*|[^\\S\\n]+)${PLACE_LINK})?(?!${PLACE_ABBREVIATION}(?!\\p{L}))\\p{Lu}[\\p{L}'’]+`;
const PLACE_NAME = `${PLACE_WORD}(?:[^\\S\\n]+${PLACE_LINK}${PLACE_WORD})*`;
/** "en Barrio Cerrado", but not "en Barrio Cerrado Los Alisos": a kind of place names none. */
const PLACE_KIND_ALONE =
  "(?:(?:Barrio|Fraccionamiento|Condom[ií]nio|Coto|Country|Privada|Urbanizaci[óo]n|Complejo)(?:[^\\S\\n]+(?:Cerrado|Privado|Fechado|Residencial|Cerrada|Privada))?|(?:Gated[^\\S\\n]+)?Community)(?!\\p{L}|[^\\S\\n]+(?:(?:de|del|la|las|los|el|da|do|dos|das|of|the)[^\\S\\n]+)*\\p{Lu})";
/** "en Palermo", "in Arabian Ranches", but not "en Av. Santa Fe 3500" or "en Venta". */
const INLINE_PLACE = new RegExp(
  `(?<!\\p{L})(?:in|en|em)[^\\S\\n]+(?:(?:la|el|las|los|the)[^\\S\\n]+)?(?!(?:Av|Avda|Avenida|Calle|Rua|Gral|Venta|Venda|Alquiler|Renta)(?!\\p{L}))(?!${PLACE_KIND_ALONE})(${PLACE_NAME})(?=[^\\S\\n]*(?:[,.;|(\\n$€£–-]|$|(?:USD|U\\$S|US\\$|R\\$|AED|MXN|ARS|EUR)(?!\\p{L})))`,
  'u',
);

/** "Jardim Paulista", "Avenida Jardín Botánico": a place, not a garden. */
const GARDEN_IN_A_NAME =
  /(?<!\p{L})Jard(?:im|[ií]n)[^\S\n]+(?:(?:de|del|la|las|los|da|do|dos|das)[^\S\n]+)*(?!(?:Propio|Privado|Privativo|Amplio|Grande)(?!\p{L}))\p{Lu}\p{L}+/gu;

const AMENITY_PATTERNS: Array<[RegExp, string]> = [
  [/\b(pool|pileta|piscina|alberca)\b/i, 'Pool'],
  [/\b(balcony|balc[oó]n|varanda)\b/i, 'Balcony'],
  [/\b(terrace|terraza)\b|\bterra[cç]o(?!\p{L})/iu, 'Terrace'],
  [/\bpatio\b|(?<!\p{L})p[aá]tio\b/iu, 'Patio'],
  [/\b(gym|gimnasio|academia)\b/i, 'Gym'],
  [/\b(security(?! deposit)|seguridad|portaria\s*24|seguran[cç]a)\b/i, 'Security'],
  [/\b(bbq|grill|parrilla|churrasqueira)\b/i, 'BBQ'],
  [/\b(garden|jard[ií]n|jardim)\b/i, 'Garden'],
  [/\b(elevator|ascensor|elevador)\b/i, 'Elevator'],
];

/** "Sin ascensor", "no pool or gym", "não tem piscina nem academia". */
const AMENITIES_IT_LACKS = (() => {
  const amenity = `(?:${AMENITY_PATTERNS.map(([re]) => re.source).join('|')})`;
  return new RegExp(
    `(?<!\\p{L})(?:sin|sem|without|lacks|n[ãa]o\\s+(?:tem|possui|h[áa])|no(?:\\s+(?:tiene|hay|posee|cuenta\\s+con))?|(?:does\\s+not|doesn['’]?t)\\s+have)` +
      `\\s+(?:(?:ni|nem|un|una|um|uma|an?|any)\\s+)*${amenity}(?:\\s*,?\\s*(?:ni|nem|nor|or|o|ou)\\s+${amenity})*`,
    'giu',
  );
})();

function extractAmenities(raw: string): string[] {
  const text = raw.replace(GARDEN_IN_A_NAME, ' ').replace(AMENITIES_IT_LACKS, ' ');
  return AMENITY_PATTERNS.filter(([re]) => re.test(text)).map(([, label]) => label);
}

/** "5 minutes from downtown", "a 200 metros del subte" */
const DISTANCE = /\d[^\S\n]*(?:min\p{L}*|m|mts?|metros?|meters?|kms?|miles?|cuadras?|quadras?|blocks?)(?!\p{L})/iu;

/** "Excelente ubicación: ..." is a sentence, "Nosso endereço: ..." the office. */
const NOT_A_LABEL =
  '(?<!(?:excelente|inmejorable|[óo]tima|[óo]ptima|privilegiada|great|prime|excellent|perfect|nosso|nuestra|our|office)[^\\S\\n])';
/** The address under the name of an agency is where the agency is. */
const OFFICE_ADDRESS =
  /^[^\n:]{0,60}(?<!\p{L})(?:inmobiliaria|imobili[áa]ri[ao]s?|im[óo]veis|propiedades|bienes ra[ií]ces|realty|estate agents?)(?!\p{L})[^\n:]{0,60}\n+[^\S\n]*(?:address|direcci[óo]n|endere[çc]o)[^\S\n]*:[^\n]*$/gimu;
const ON_REQUEST = /^(?:a |para |sob )?(?:consult\p{L}*|confirmar|on request|upon request|ask|tbd|n\/a)(?!\p{L})[^\d]*$/iu;
/** "Localização: excelente, próximo a escolas" */
const SALES_TALK =
  /^(?:a )?(?:excelente|inmejorable|[óo]tim[ao]|[óo]ptim[ao]|privilegiad[ao]|great|prime|excellent|perfect|pr[óo]xim[ao]|pertinho|perto|cerca|cercan[ao]|close|near|rua tranquila|calle tranquila|tranquil[ao]|central[ií]sim[ao]|consultar|confirmar|on request)(?!\p{L})/iu;

/** A model may answer with the heading: a street in the text says more. */
function betterAddress(model: string | undefined, own: string | undefined, market?: string | null): string | undefined {
  if (!model) return own;
  return own && !isStreet(model, market) && isStreet(own, market) ? own : model;
}

/**
 * Deterministic $0 regex parser for pasted listing text (EN / ES / PT).
 * Guarantees a 1-click $0 import path even for WAF-blocked portals and
 * instances with zero AI keys configured.
 */
export function parseListingTextRegex(
  rawText: string,
  market?: string | null,
): ScrapedListing {
  const text = rawText.trim();
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const operationType = inferOperationType(text);
  const { price } = readPrice(text, operationType);
  const priceCents = price && Math.round(price.value * 100);
  const currency = price && resolveCurrency(price.mark, text, market);

  const counts = labelsBeforeNumbers(text);
  const beds =
    extractCount(
      counts,
      'bed(?:room)?s?|bdrms?|bhk|br|bds?|dorm(?:it[óo]rio)?s?|rec[áa]maras?|recs?|hab(?:s|itaci[óo]n|itaciones)?|quartos?',
    ) ?? extractCount(counts, 'su[íi]tes?');
  const baths =
    countWithHalves(counts, 'bath(?:room)?s?|ba|ba[ñn]os?|banheiros?') ??
    // "2 wc" next to "2 baños" are toilets; by themselves they are the bathrooms.
    extractCount(counts, 'wcs?');
  const parkingSpots = extractCount(
    counts,
    '(?:car )?(?:parking|garages?)|car spaces?|garajes?|garagem|garagens|cocheras?|vagas?|estacionamientos?|caj[óo]n(?:es)?',
  );

  const propertyType = inferPropertyType(text, { beds, market });
  const isLand = propertyType === 'land';
  const sqft = counts.match(UNIT_FIRST)?.[1];
  // "Baths 2 Sq Ft 1500" is no home of 2 ft².
  const m2 = [text, counts, sqft ? `${sqft} sqft` : '']
    .map((from) => readAreaM2(from, isLand))
    .find((area) => area != null && area >= 5);
  const amenities = extractAmenities(text);

  const labelledPlace = (names: string) => {
    const value = labelled(text.replace(OFFICE_ADDRESS, ''), `${NOT_A_LABEL}(?:${names})`);
    return value && withoutSentence(value, market);
  };
  const givenAddress = labelledPlace('address|direcci[óo]n|endere[çc]o');
  const labeledAddress = givenAddress && ON_REQUEST.test(givenAddress) ? undefined : givenAddress;
  const labeledLocation = labelledPlace('location|ubicaci[óo]n|localiza[çc][ãa]o');
  const labeledNeighborhood = labelled(text, 'neighbou?rhood|barrio|bairro|colonia');
  // A pin says where, but not whether that is a street or a neighborhood.
  const pinned = valueAfter(text, '📍(?![^\\n:]*:)')?.split(/\s*\p{Extended_Pictographic}/u)[0]?.trim();
  const pinnedStreet = pinned != null && isStreet(pinned, market);
  const neighborhood =
    labeledNeighborhood ??
    text.match(INLINE_PLACE)?.[1] ??
    (pinned && !pinnedStreet && !/\d/.test(pinned) ? pinned : undefined);

  const found = findStreet(lines, { place: neighborhood, market });
  // "Location: Palermo" says less than a street, and "5 minutes from downtown" is no address.
  const isPlace = (place: string | undefined) => place && !DISTANCE.test(place) && !SALES_TALK.test(place);
  const street =
    labeledAddress ??
    [labeledLocation, pinned].find((place) => place && isStreet(place, market)) ??
    found ??
    [labeledLocation, pinned].find((place) => isPlace(place) && /\d/.test(place!));
  const firstLine = lines[0]?.slice(0, 120);
  const address =
    street ?? [labeledLocation, pinned].find(isPlace) ?? labeledNeighborhood ?? firstLine ?? 'Unknown address';
  // Title and description are public, the street may not be.
  const title = street ? headingWithoutStreet(lines, street).slice(0, 120) : (firstLine ?? 'Property');

  const fees = readFees(text, market).flatMap(({ key, cadence, value, mark }) => {
    const feeCurrency = resolveCurrency(mark, text, market);
    return feeCurrency ? [{ key, cadence, amountCents: Math.round(value * 100), currency: feeCurrency }] : [];
  });

  return normalizeListing({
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
    fees: fees.length > 0 ? fees : undefined,
    descriptionLong: (street ? withoutStreet(text, street) : text).slice(0, 4000) || undefined,
    photos: [],
  });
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
  const regexListing = parseListingTextRegex(opts.text, opts.market);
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
        'A rent is the monthly one: use null when only a weekly, daily or yearly rent is given. Fees, deposits and mortgage payments are not the price.',
        'Convert area to square meters (m2), up to two decimals. Use null for unknown fields — never invent facts.',
      ].join(' '),
      user: text.slice(0, 8000),
      temperature: 0,
      maxTokens: 500,
      responseSchema: EXTRACTION_SCHEMA,
    });

    const parsed = JSON.parse(extractJsonFromText(res.text)) as Record<string, unknown>;
    const num = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : undefined;
    const area = (v: unknown): number | undefined =>
      typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : undefined;
    const str = (v: unknown): string | undefined =>
      typeof v === 'string' && v.trim().length > 0 ? v.trim() : undefined;

    const modelCurrency = str(parsed.currency)?.toUpperCase();
    const opRaw = str(parsed.operationType);
    const operationType =
      regexListing.operationType ??
      (opRaw === 'sale' || opRaw === 'rent' || opRaw === 'temporary' ? opRaw : undefined);

    // What the text states clearly beats the model. Where the parser would not
    // choose, the model may, but only an amount that the text can offer as price.
    const reading = readPrice(text, operationType);
    const modelCents = num(parsed.priceCents);
    const picked = reading.price ?? (modelCents == null ? undefined : reading.offered(modelCents / 100));
    const priceCents = picked
      ? Math.round(picked.value * 100)
      : reading.hasAmounts
        ? undefined
        : modelCents;
    const mark = picked?.mark;

    const ptRaw = str(parsed.propertyType);
    const propertyType =
      PROPERTY_TYPES.find((type) => type === ptRaw) ?? regexListing.propertyType;

    const amenities = Array.isArray(parsed.amenities)
      ? parsed.amenities.filter((a): a is string => typeof a === 'string' && a.trim().length > 0)
      : regexListing.amenities;

    const modelArea = area(parsed.m2);
    const address = betterAddress(str(parsed.address), regexListing.address, opts.market);
    // The street may be the parser's, the model's, or both. The first line is none.
    const streets = [address, regexListing.address].filter(
      (a) => a != null && /\d/.test(a) && !DISTANCE.test(a) && (isStreet(a, opts.market) || (a === str(parsed.address) && !describesHome(a))),
    );
    const keepPrivate = (public_: string | undefined) =>
      streets.reduce((text, street) => text && withoutStreet(text, street!), public_) || undefined;

    return {
      listing: normalizeListing({
        source: 'paste_text',
        title: keepPrivate(str(parsed.title)) ?? keepPrivate(regexListing.title) ?? '',
        address,
        neighborhood: str(parsed.neighborhood) ?? regexListing.neighborhood,
        propertyType,
        operationType,
        priceCents,
        // The text's own mark and the market beat the model, which reads any
        // "$" as US dollars. A foreign dollar ("C$") stays open for the form, and
        // so do "pesos" that the model takes for dollars.
        currency:
          (mark && resolveCurrency(mark, text, opts.market)) ??
          (mark === '?$' || (mark === 'pesos' && modelCurrency === 'USD') ? undefined : modelCurrency),
        beds: num(parsed.beds) ?? regexListing.beds,
        baths: num(parsed.baths) ?? regexListing.baths,
        m2:
          regexListing.m2 ??
          (modelArea && isOfferedArea(text, propertyType === 'land', modelArea) ? modelArea : undefined),
        parkingSpots: num(parsed.parkingSpots) ?? regexListing.parkingSpots,
        amenities: amenities && amenities.length > 0 ? amenities : undefined,
        fees: regexListing.fees,
        descriptionLong: keepPrivate(str(parsed.descriptionLong) ?? regexListing.descriptionLong),
        photos: [],
      }),
      extractionMethod: 'llm',
    };
  } catch {
    return { listing: regexListing, extractionMethod: 'regex' };
  }
}
