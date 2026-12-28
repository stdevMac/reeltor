import type { ScrapedListing } from './types';
import { moneyIn, type Mark } from './pasted-amounts';

type Cadence = NonNullable<ScrapedListing['fees']>[number]['cadence'];

/** The fees each market's form asks for, as ads name them. */
const FEES: Record<string, Array<[key: string, cadence: Cadence, names: string]>> = {
  AR: [['expensas', 'monthly', 'expensas']],
  BR: [
    ['condominio', 'monthly', 'condom[ií]nio|cond\\.?'],
    ['iptu', 'annual', 'iptu'],
  ],
  US: [
    ['hoa', 'monthly', 'hoa(?:[^\\S\\n]+(?:fees?|dues))?'],
    ['property_tax', 'annual', 'property[^\\S\\n]+tax(?:es)?'],
  ],
  MX: [
    ['mantenimiento', 'monthly', '(?:cuota[^\\S\\n]+de[^\\S\\n]+)?mantenimiento'],
    ['predial', 'annual', 'predial'],
  ],
  ES: [
    ['comunidad', 'monthly', '(?:gastos[^\\S\\n]+de[^\\S\\n]+)?comunidad'],
    ['ibi', 'annual', 'ibi'],
  ],
  UAE: [['service_charge', 'annual', 'service[^\\S\\n]+charges?']],
  UK: [
    ['service_charge', 'annual', 'service[^\\S\\n]+charges?'],
    ['ground_rent', 'annual', 'ground[^\\S\\n]+rent'],
  ],
};

const MONTHLY = /^[^\S\n]*[()]?[^\S\n]*(?:\/|per|por|al|ao|a|paid|billed)?[^\S\n]*(?:mo|mth|month|monthly|mes|m[êe]s|mensual(?:es)?|mensal|mensais|p\.?c\.?m)(?!\p{L})/iu;
const ANNUAL = /^[^\S\n]*[()]?[^\S\n]*(?:\/|per|por|al|ao|a|paid|billed)?[^\S\n]*(?:yr|year|yearly|annum|annual(?:ly)?|a[ñn]o|ano|anual(?:es)?|anuais|p\.?a\.?)(?!\p{L})/iu;
/** Some other period anywhere next to the fee: "HOA $300 every quarter", "Annual HOA: $600". */
const NOT_MONTHLY =
  /(?<!\p{L})(?:quarter\p{L}*|qtr|bimest\p{L}*|bimonthly|trimest\p{L}*|semest\p{L}*|semi-?annual\p{L}*|annual\p{L}*|annum|anual\p{L}*|anuais|year(?:ly)?|yr|a[ñn]o|ano|p\.?a|weekly|week|semanal|every[^\S\n]+\d|cada[^\S\n]+\d|one-?[^\S\n]?time|transfer|initial|[úu]nic[ao])(?!\p{L})/iu;
const PER_AREA = /^.{0,25}(?:\/|(?<!\p{L})(?:per|por|p)(?!\p{L}))[^\S\n]*(?:sq|ft|m[²2t])/iu;
const PER_SOMETHING = /^[^\S\n]*(?:\/|(?:per|por|x)(?!\p{L}))/iu;
/** The fee is inside the amount: "Alquiler + expensas $ 850.000", "with HOA". */
const PART_OF_TOTAL = /(?:\+|\/|&|(?:tax(?:es)?|insurance|mortgage|alquiler|renta|rent|aluguel|iptu|loca[çc][ãa]o)[^\S\n]*,|(?<!\p{L})(?:con|y|e|m[áa]s|mais|com|inclu\p{L}*|inc\.?|and|with|plus))[^\S\n]*$/iu;
/** "Bajas expensas USD 145.000": the price of the home. */
const PRAISED = /(?<!\p{L})(?:no[^\S\n]+\p{L}{2,12}[^\S\n]+(?:or|nor)|baj[ao]s?|m[íi]nimas?|low|baix[ao]s?|pocas?|sin|sem|no|without|zero)[^\S\n]*$/iu;
const AMOUNT_LINE = /^(?:(?:r|us)?\$|€|£|aed|mxn|ars)[^\S\n]*\d|^\d[\d.,]*[^\S\n]*€/iu;
const AMOUNT_NAME = /^(?:condom[ií]nio|iptu|aluguel|venda|total|expensas|alquiler|venta|renta|mantenimiento|predial|comunidad|ibi|hoa(?: fees?| dues)?|price|rent|service charge|ground rent):?$/iu;

/** Portals copy as "Condomínio" and "R$ 640" on two lines. Some put the amount first: those stay apart. */
function joinNames(text: string): string[] {
  const lines = text.split('\n').map((line) => line.trim());
  return lines.map((line, i) => {
    if (!AMOUNT_NAME.test(line) || !AMOUNT_LINE.test(lines[i + 1] ?? '')) return line;
    let next = i + 2;
    while (AMOUNT_NAME.test(lines[next] ?? '') && AMOUNT_LINE.test(lines[next + 1] ?? '') && next < i + 20) next += 2;
    return AMOUNT_NAME.test(lines[next] ?? '') ? line : `${line.replace(/:$/, '')}: ${lines[i + 1]}`;
  });
}

/** No monthly fee is higher: the amount is something else. */
const MOST_PER_MONTH: Record<string, number> = { USD: 5_000, EUR: 5_000, GBP: 5_000, BRL: 30_000, MXN: 60_000 };

export interface PastedFee {
  key: string;
  cadence: Cadence;
  value: number;
  mark: Mark;
}

/**
 * Fees with the name right next to the amount: "Expensas: $ 85.000", "HOA $250/mo",
 * "$250/mo HOA". A yearly one has to say so, as IPTU and taxes are quoted both ways.
 */
export function readFees(text: string, market?: string | null): PastedFee[] {
  const wanted = market ? FEES[market] : undefined;
  if (!wanted) return [];
  const found = new Map<string, PastedFee>();
  const lines = joinNames(text);
  for (const [at, line] of lines.entries()) {
    const money = moneyIn(line.slice(0, 2000));
    // "HOA Fee Frequency: Annually" on the next line of an MLS sheet
    const frequency = /frequen|periodic/i.test(lines[at + 1] ?? '') ? ` ${lines[at + 1]}` : '';
    for (const [key, cadence, names] of wanted) {
      if (found.has(key)) continue;
      const before = new RegExp(`(?<!\\p{L})(?:${names})(?!\\p{L})(?:[^\\S\\n]{1,3}(annual|anual|monthly|mensual|mensal))?[^\\S\\n]{0,3}(?:[:=(~–-]|(?:de|is|son|aprox\\.?|approx\\.?)(?!\\p{L}))?[^\\S\\n]{0,3}$`, 'iu');
      const after = new RegExp(`^[^\\S\\n]*(?:/[^\\S\\n]*(?:mo|month|mes|m[êe]s|yr|year|a[ñn]o|ano)[^\\S\\n]+)?(?:(?:de|in)[^\\S\\n]+)?(?:${names})[^\\S\\n]*(?:$|[.,;|)])`, 'iu');
      for (const [i, m] of money.entries()) {
        const lead = line.slice(money[i - 1]?.end ?? 0, m.start);
        const rest = line.slice(m.end, money[i + 1]?.start);
        const label = lead.match(before);
        // "Alquiler $ 500.000 expensas" may only name what comes on top.
        const behind = !label && after.test(rest) && (money[i + 1] == null || /[.,;|)]/.test(rest)) && (/^[^\S\n]*(?:de|in|\/)/iu.test(rest) || /^hoa/i.test(names));
        if ((!label && !behind) || !m.value || m.low) continue;
        const ahead = label ? lead.slice(0, label.index) : '';
        if (PRAISED.test(ahead) || (i === 0 && PART_OF_TOTAL.test(ahead))) continue;
        if (PER_AREA.test(rest)) continue;
        const said = label?.[1]?.toLowerCase();
        const yearly = ANNUAL.test(rest) || said === 'annual' || said === 'anual' || (label != null && /(?<!\p{L})(?:annual|yearly|anual)[^\S\n]*$/iu.test(ahead));
        const monthly = !yearly && (MONTHLY.test(rest) || /^mens|^month/.test(said ?? ''));
        if (cadence === 'annual') {
          if (!yearly) continue;
        } else if (!monthly && (yearly || PER_SOMETHING.test(rest) || NOT_MONTHLY.test(`${ahead.slice(-30)} ${rest.slice(0, 40)}${frequency}`))) continue;
        if (cadence === 'monthly' && m.value > (MOST_PER_MONTH[m.mark === '$' && market === 'US' ? 'USD' : m.mark] ?? Infinity)) continue;
        found.set(key, { key, cadence, value: m.value, mark: m.mark });
        break;
      }
    }
  }
  return [...found.values()];
}
