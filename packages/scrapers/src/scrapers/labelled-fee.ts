import { withoutTags } from './html';
import { readPortalPrice } from './pasted-amounts';

const MARK = '(?:R\\$|US\\s?\\$|U\\$[SD]?|\\$|(?:USD|MXN|MN|BRL)(?!\\p{L})\\s{0,60}\\$?)';

/**
 * A fee beside its label in the text of a page: "Condomínio: R$ 650",
 * "IPTU 2024 R$ 1.200". Only a number with a currency mark is an amount, so
 * "condomínio com 24h de portaria" and "mantenimiento 24 horas" are none.
 */
export function labelledFee(
  html: string,
  label: string,
  currency: string,
): { amountCents: number; currency: string } | undefined {
  const text = withoutTags(html).replace(/&nbsp;/g, ' ');
  const re = new RegExp(
    `(?<!\\p{L})(?:${label})(?:[^\\S\\n]*(?:de[^\\S\\n]+)?20\\d\\d)?((?:(?!R\\$|US)[^\\d$.,;|]){0,30})(${MARK}\\s{0,60}\\d[\\d.,]*)`,
    'giu',
  );
  for (const [, between, amount] of text.matchAll(re)) {
    // "Casa em condomínio, valor R$ 850.000" states the price, as does
    // "expensas incluidas $650.000".
    if (/(?<!\p{L})(?:valor|pre[çc]o|precio|venda|venta|aluguel|renta|inclu\p{L}+)(?!\p{L})/iu.test(between!)) continue;
    const fee = readPortalPrice(amount, currency);
    if (fee.priceCents) return { amountCents: fee.priceCents, currency: fee.currency ?? currency };
  }
  return undefined;
}
