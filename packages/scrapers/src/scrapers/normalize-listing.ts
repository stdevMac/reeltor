import { MAX_LISTING_TEXT } from './html';
import { inferOperationType } from './operation-type';
import { currencyOf, periodOfAmount } from './pasted-amounts';
import type { NormalizedListing, ScrapedListing } from './types';

/** "$ 1.111.111" and "123456" stand for "ask us" on portals that require a price. */
const PLACEHOLDER = /^(?:1{4,}|12345\d*|9{8,})$/;

const MAX_LINE = 500;

/** Half an emoji, which a cut can leave behind, makes the database refuse the row. */
const HALF_CHARACTER = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;

const cut = (text: string | undefined, max: number) =>
  text?.slice(0, max).replace(HALF_CHARACTER, '');

/** Above this a price without a period is that of the home, not of a stay. */
const SALE_ONLY_FROM: Record<string, number> = {
  USD: 50_000,
  EUR: 50_000,
  GBP: 50_000,
  AED: 300_000,
  BRL: 300_000,
  MXN: 500_000,
};

/**
 * The one step every scraped or parsed listing goes through, so that a rule
 * about prices, sizes or counts holds for all portals. What the page does not
 * say clearly stays empty: the agent fills a blank, but trusts a number.
 */
export function normalizeListing(raw: ScrapedListing): NormalizedListing {
  const { pricePeriod, ...listing } = raw;
  const title = cut(raw.title, MAX_LINE);
  const address = cut(raw.address, MAX_LINE);
  const descriptionLong = cut(raw.descriptionLong, MAX_LISTING_TEXT);
  const text = [title, descriptionLong].filter(Boolean).join('\n');
  const value = raw.priceCents != null && raw.priceCents > 0 ? raw.priceCents / 100 : undefined;
  const period = pricePeriod ?? (value != null ? periodOfAmount(text, value) : undefined);
  const stated =
    raw.operationType ??
    (pricePeriod && (pricePeriod === 'day' ? 'temporary' : 'rent')) ??
    inferOperationType(title ?? address ?? '');
  // "Turnkey vacation rental, buy now" is for sale: nobody rents at that price.
  const tooHigh = value != null && value >= (SALE_ONLY_FROM[currencyOf(raw.currency) ?? ''] ?? Infinity);
  const operationType = stated === 'temporary' && period == null && tooHigh ? undefined : stated;

  // Rents are shown per month and the form has no other period.
  const periodFits =
    operationType === 'temporary' || period == null || (period === 'month' && operationType !== 'sale');
  // In the UAE a rent without a period is that of a year, unless it is too low.
  const perYear =
    operationType === 'rent' && period == null && currencyOf(raw.currency) === 'AED' && value != null && value >= 15_000;
  const plausible =
    !perYear &&
    value != null && value >= (operationType === 'sale' ? 1000 : 20) && !PLACEHOLDER.test(String(value));
  const priceCents = periodFits && plausible ? Math.round(raw.priceCents!) : undefined;

  const count = (n: number | undefined) => (n != null && n >= 1 && n < 100 ? Math.floor(n) : undefined);
  const area = (n: number | undefined) =>
    n != null && n >= 5 && n <= 10_000_000 ? Math.round(n * 100) / 100 : undefined;
  // A "fee" as high as the price is the price, read next to the wrong word.
  const isFee = (cents: number) =>
    cents > 0 && (raw.priceCents == null || cents < (operationType === 'sale' ? raw.priceCents / 5 : raw.priceCents));
  const fees = raw.fees?.filter((f) => isFee(f.amountCents) || f.currency !== raw.currency);

  // The import falls back to this field, so a dropped fee has to go here too.
  const expensas = raw.expensasCents;
  const expensasCurrency = raw.fees?.find((f) => f.amountCents === expensas)?.currency ?? 'ARS';
  const keepsExpensas = expensas != null && (isFee(expensas) || expensasCurrency !== raw.currency);

  return {
    ...listing,
    title,
    address,
    neighborhood: cut(raw.neighborhood, MAX_LINE),
    descriptionLong,
    expensasCents: keepsExpensas ? expensas : undefined,
    operationType,
    priceCents,
    currency: priceCents == null ? undefined : currencyOf(raw.currency),
    beds: count(raw.beds),
    baths: raw.baths != null && count(raw.baths) ? Math.floor(raw.baths * 2) / 2 : undefined,
    parkingSpots: count(raw.parkingSpots),
    m2: area(raw.m2),
    m2Covered: area(raw.m2Covered),
    fees: fees && fees.length > 0 ? fees : undefined,
  } as NormalizedListing;
}
