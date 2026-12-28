import { sqftToM2 } from '@reeltor/listings/markets';
import { withoutTags } from './html';
import type { RentPeriod, ScrapedListing } from './types';

/**
 * Prices and areas in pasted listing text.
 *
 * Every amount is collected with the words of its own segment, labelled by
 * them, and only then is one chosen. When the labels leave a real choice, the
 * answer is nothing: the agent sees an empty field, but not a wrong one.
 */

// ── Segments ────────────────────────────────────────────────────────────────

/** Full stops after these do not end a sentence. */
const ABBREVIATION = /(?<![\p{L}\d])(?:exp|cond|mant|aprox|approx|dep|av|avda|gral|sup|const|cub|tot|sq|dhs?|mts?|nro|ref|est|S\/|\p{L})$/iu;
const LABEL_LINE = /(?:precio|pre[çc]o|price|valor|total|venta|venda|sale|alquiler|aluguel|renta|rent|expensas|condom[ií]nio|iptu|ibi|hoa|fees?|charges?|deposit|dep[óo]sito|fianza|mantenimiento|comunidad|gastos|enganche|entrada|anticipo|apartado|se[ñn]a|superficie|[áa]rea|size|terreno|lote?|parcela|plot|USD|U\$S|US\$|AED|EUR|GBP|MXN|ARS|BRL|R\$|[$€£]|(?:superficie|sup\.?|[áa]rea|metros)\s+(?:cub\p{L}*|cobert\p{L}*|[úu]til|constru\p{L}+|privativa|privada|edificada|habitable|interna|interior))\s*:?\s*$/iu;

/** "Precio", "Terreno:", but not "5.000 € deposit", which has its amount. */
function isLabel(cell: string): boolean {
  return cell.length < 60 && !/\d/.test(cell) && LABEL_LINE.test(cell);
}

interface Segment {
  text: string;
  /** Line of the text where the segment starts, blank lines not counted. */
  line: number;
}

function cells(line: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of line.matchAll(/[|·•;✅✔➡▪■●]|(?<![.!?])[.!?]+(?=\s)/gu)) {
    if (m[0] === '.' && ABBREVIATION.test(line.slice(Math.max(start, m.index - 12), m.index))) continue;
    out.push(line.slice(start, m.index));
    start = m.index + m[0].length;
  }
  return [...out, line.slice(start)];
}

const AREA_UNIT_LINE = /^(?:m²|m2|mts?\.?[²2]?|sqm|sq\.?\s*(?:m|ft)|sqft|sf|ft²|square\s*f(?:ee|oo)t|metros?\s*[cq]uadrados?|pies\s*cuadrados?)\.?$/iu;
const NUMBER_LINE = /^[$€£]?\s*\d[\d.,]*$/;
const COLUMN_LABEL =
  /^(?:(?:full|half|car|total|private|medios?|toilettes?|covered)\s+)?(?:price|precio|pre[çc]o|valor|beds?|bedrooms?|baths?|bathrooms?|garages?|parking|dormitorios?|rec[áa]maras?|habitaciones|quartos?|ba[ñn]os?|banheiros?|cocheras?|vagas?|ambientes?|year built|su[íi]tes?|superficie|area|[áa]rea|size)(?:\s+(?:spots?|spaces?|completos?|de garagem))?$/iu;

/** A column of numbers and names starts with a number: "3", "beds", "1,500", "sqft". */
export function numberComesFirst(lines: string[], number: number): boolean {
  let at = number;
  while (
    at > 0 &&
    (NUMBER_LINE.test(lines[at]!)
      ? COLUMN_LABEL.test(lines[at - 1]!) || AREA_UNIT_LINE.test(lines[at - 1]!)
      : NUMBER_LINE.test(lines[at - 1]!))
  ) {
    at--;
  }
  return NUMBER_LINE.test(lines[at]!);
}

/** Lines, sentences and table cells, with a label on its own line kept beside its value. */
export function segments(text: string): Segment[] {
  const lines = text
    .split(/\r?\n/)
    // Long runs of spaces are slow to match, and mean nothing.
    .map((l) => l.trim().replace(/(\s)\s+/g, '$1'))
    .filter(Boolean);
  const out: Segment[] = [];
  for (let i = 0; i < lines.length; i++) {
    const line = i;
    let joined = lines[i]!;
    while (
      i + 1 < lines.length &&
      isLabel(cells(joined).at(-1)!) &&
      /^[^\p{L}\d\n]*(?:(?:USD|U\$S|US\$|AED|EUR|GBP|MXN|ARS|BRL|R\$|Dhs?)\s*)?[$€£]?\s*\d/iu.test(lines[i + 1]!)
    ) {
      joined += ` ${lines[++i]!}`;
    }
    // "1,500", then "sqft": unless the unit names the number that follows it.
    if (
      /^\d[\d.,]*$/.test(lines[i]!) &&
      AREA_UNIT_LINE.test(lines[i + 1] ?? '') &&
      (!NUMBER_LINE.test(lines[i + 2] ?? '') || numberComesFirst(lines, i))
    ) {
      joined += ` ${lines[++i]!}`;
    }
    out.push(...cells(joined).map((cell) => ({ text: cell, line })));
  }
  return out.filter((s) => s.text.trim());
}

// ── Numbers and currency marks ──────────────────────────────────────────────

const THOUSAND = /^(?:k|mil|thousand)$/i;
const NUMBER =
  "(\\d(?:[\\d.,'’\\u00a0\\u202f]{0,20}\\d)?)(?:[^\\S\\n]*(k|m|mm|mn|mdp|mi|mil|thousand|million|mill[oó]n(?:es)?|milh(?:[ãa]o|[õo]es))(?![\\p{L}\\d²]))?";

export function parseAmount(rawNumber: string, suffix?: string): number | undefined {
  let cleaned = rawNumber.replace(/\s+/g, '').replace(/(?<![.,])[.,]+$/, '');
  // Mexican "2'500,000": the apostrophe marks the millions.
  if (/['’]/.test(cleaned)) cleaned = cleaned.replace(/['’]|[.,](?=\d{3}(?!\d))/g, '');
  const grouped = /^\d{1,3}(?:[.,]\d{3})+$/.test(cleaned) ? Number(cleaned.replace(/[.,]/g, '')) : undefined;

  if (suffix) {
    if (grouped) {
      // "1.250 mil" is 1,250,000, but "250.000 mil" already spells the zeros.
      if (THOUSAND.test(suffix)) return grouped < 10_000 ? grouped * 1_000 : grouped;
      // Three groups leave nothing to multiply; "1.250 M" could be either.
      return grouped >= 1_000_000 ? grouped : undefined;
    }
    const num = Number(cleaned.replace(/,/g, '.'));
    if (!Number.isFinite(num) || num <= 0) return undefined;
    return Math.round(num * (THOUSAND.test(suffix) ? 1_000 : 1_000_000));
  }

  // Dot thousands (1.250.000,50) or comma thousands (250,000.50).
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

/** A mark that names no country: the market decides. */
export type Mark = string | '$' | 'pesos' | '?$';

function word(names: string): string {
  return `(?<!\\p{L})(?:${names})(?!\\p{L})[^\\S\\n]*\\$?`;
}

/** "?$" is some other dollar ("C$", "S$"): the form asks which. */
const MARKS: Array<[mark: Mark, pattern: string]> = [
  ['USD', `${word('USD|US dollars|d[óo]lares|dlls?|dls')}|(?<!\\p{L})(?:US\\s?\\$|U\\$[SD]?)`],
  ['BRL', `(?<!\\p{L})R\\$|${word('BRL|reais')}`],
  ['AED', word('AED|dirhams?|dhs?')],
  ['EUR', `€|${word('EUR|euros?')}`],
  ['GBP', `£|${word('GBP')}`],
  ['MXN', `${word('MXN|pesos mexicanos')}|(?<!\\p{L})(?:MX\\$|M\\.\\s?N\\b\\.?)|(?<=\\d{3}(?:\\.\\d\\d)?[^\\S\\n]?)MN(?!\\p{L})|(?<!\\p{L})MN(?=[^\\S\\n]*\\$?\\d{1,3}[,.'’]\\d{3})`],
  ['ARS', `${word('ARS|pesos argentinos')}|(?<!\\p{L})AR\\$`],
  ['SAR', word('SAR')],
  ['EGP', word('EGP')],
  ['PEN', `${word('PEN')}|(?<!\\p{L})S\\/\\.?(?=\\s*\\d)`],
  ['COP', word('COP|pesos colombianos')],
  ['CLP', word('CLP|pesos chilenos')],
  ['UYU', word('UYU|pesos uruguayos')],
  ['CAD', word('CAD')],
  ['AUD', word('AUD')],
  ['?$', '(?<!\\p{L})\\p{L}{1,2}\\$'],
  ['$', '\\$'],
  ['pesos', word('pesos')],
];
const MARK = new RegExp(MARKS.map(([, pattern]) => `(${pattern})`).join('|'), 'giu');
const UNNAMED = new Set<Mark>(['$', 'pesos', '?$']);

/** "USD 3 ambientes", "€ 95 m²": the number counts something else. */
const COUNTS_SOMETHING =
  /^(?:\+(?=[^\S\n]*(?:\d|bed|br|bd|ba|hab|dorm|rec|amb))|[^\S\n]*(?:[-–][^\S\n]*)?(?:[ºª°²%]|(?:st|nd|rd|th|m2|m²|mts?|metros?|sq\w*|ft²?|hab\w*|dorm\w*|bed\w*|br|bd|bath\w*|ba|ba[ñn]\w*|banh\w*|quartos?|su[íi]tes?|vagas?|rec[áa]?m?\w*|amb\w*|piso|planta|andar|floors?|cocheras?|garage|parking|cuotas|parcelas)(?!\p{L})))/iu;

const ON_REQUEST = /^[^\S\n]*(?:a[^\S\n]+)?(?:consultar|convenir|on request|sob consulta)/i;

interface Span {
  start: number;
  end: number;
}
interface Money extends Span {
  mark: Mark;
  value: number | undefined;
  raw: string;
  /** The next amount is the upper end of this one: "$1,895 - $2,250". */
  low?: boolean;
}

/** Each number next to a currency mark. A number is never read as part of another. */
export function moneyIn(text: string): Money[] {
  const marks = [...text.matchAll(MARK)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    mark: MARKS[m.slice(1).findIndex((g) => g !== undefined)]![0],
  }));
  if (marks.length === 0) return [];
  let bare = '';
  for (const { start, end } of marks) bare += text.slice(bare.length, start) + '\0'.repeat(end - start);
  bare += text.slice(bare.length);
  const numbers = [...bare.matchAll(new RegExp(`(?<![\\p{L}\\d.,/#])${NUMBER}`, 'giu'))].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
    raw: m[1]!,
    unit: m[2],
    marks: [] as typeof marks,
    low: false,
  }));

  let nearest = 0;
  for (const [i, mark] of marks.entries()) {
    while (nearest < numbers.length && numbers[nearest]!.end <= mark.start - 9) nearest++;
    const close = numbers.slice(nearest, nearest + 16);
    const before = close.find((n) => n.end <= mark.start && mark.start - n.end < 9 && /^(?:[.,]?[-–])?[^\S\n]*(?:de[^\S\n])?$/.test(text.slice(n.end, mark.start)));
    const after = close.find((n) => n.start >= mark.end && n.start - mark.end < 4 && /^[\s.:]{0,3}$/.test(text.slice(mark.end, n.start)));
    // "$ 450,000 garage" is no count of garages.
    // "HOA $250 garage" is none either.
    const counts =
      after && !after.unit && COUNTS_SOMETHING.test(text.slice(after.end)) &&
      (before != null || !/^[^\S\n]*(?:garage|parking|cochera|vaga)(?!\p{L})/iu.test(text.slice(after.end))) &&
      !(/[.,'’]\d{3}/.test(after.raw) && !/^[^\S\n]*(?:m²|m2|mt|sq|ft)/i.test(text.slice(after.end)));
    if (!before || !after) {
      const only = before ?? (counts ? undefined : after);
      only?.marks.push(mark);
      continue;
    }
    const spelled = before.unit != null || /[.,'’]\d{3}/.test(before.raw);
    const next = marks[i + 1];
    const followed = next != null && /^[^\S\n]*$/.test(text.slice(after.end, next.start));
    // "expensas $ 50.000 USD 98.000": the first has its own mark.
    if (!counts && !followed && before.marks.length > 0 && /[.,'’]\d{3}/.test(after.raw)) after.marks.push(mark);
    else if (counts || before.marks.length > 0 || (spelled && followed)) before.marks.push(mark);
    else if (spelled) {
      // "120.000 USD 900": either number can own the mark, so both are read.
      before.marks.push(mark);
      after.marks.push(mark);
    }
    // A street number, year or code in front of the mark is not an amount.
    else after.marks.push(mark);
  }

  // Both ends of a range share the mark and the magnitude: "USD 120 - 150 mil".
  const grouped = (raw: string) => /[.,'’]\d{3}/.test(raw);
  numbers.forEach((a, i) => {
    const b = numbers[i + 1];
    if (!b || (a.marks.length === 0 && b.marks.length === 0)) return;
    if (!/^(?:\.[-–])?\s*(?:[-–—]|a|to|y|and|hasta|at[ée])\s*$/iu.test(bare.slice(a.end, b.start).replaceAll('\0', ' '))) return;
    if (b.marks.length === 0 && !b.unit && COUNTS_SOMETHING.test(text.slice(b.end))) return;
    // "Unit 1204 - $1,850" is no range: a bare end has to look like an amount.
    const isAmount = (n: typeof a, other: typeof a) =>
      n.marks.length > 0 || n.unit != null || grouped(n.raw) || (/^\d{3}$/.test(n.raw) && (n === b || other.marks[0]!.start > b.start)) || (n === a && b.unit != null);
    if (!isAmount(a, b) || !isAmount(b, a)) return;
    // "$ 50.000 - USD 98.000" are two amounts.
    if (a.marks.length > 0 && b.marks.length > 0 && !a.marks.some((m) => b.marks.some((o) => o.mark === m.mark))) return;
    const high = parseAmount(b.raw, b.unit);
    const scaled = a.unit || !b.unit || grouped(a.raw) ? undefined : parseAmount(a.raw, b.unit);
    const unit = scaled && high && scaled < high ? b.unit : a.unit;
    const low = parseAmount(a.raw, unit);
    if (!low || !high || low >= high || high > low * 3) return;
    a.unit = unit;
    a.low = true;
    const shared = [...a.marks, ...b.marks];
    a.marks = a.marks.length > 0 && a.marks.some((m) => !UNNAMED.has(m.mark)) ? a.marks : shared;
    b.marks = b.marks.length > 0 && b.marks.some((m) => !UNNAMED.has(m.mark)) ? b.marks : shared;
  });

  return numbers
    .filter((n) => n.marks.length > 0 && !ON_REQUEST.test(text.slice(Math.max(n.end, ...n.marks.map((m) => m.end)))))
    .map((n) => {
      // "$250,000 MXN": the code says which "$" it is.
      const mark = (n.marks.find((m) => !UNNAMED.has(m.mark)) ?? n.marks.find((m) => m.mark !== '$') ?? n.marks[0]!).mark;
      return {
        // A mark shared with the other end of a range stands farther away.
        start: Math.min(n.start, ...n.marks.filter((m) => n.start - m.end < 4 && m.start < n.start).map((m) => m.start)),
        end: Math.max(n.end, ...n.marks.filter((m) => m.start - n.end < 9 && m.start >= n.end && !/\d/.test(text.slice(n.end, m.start))).map((m) => m.end)),
        low: n.low,
        mark,
        value: parseAmount(n.raw, n.unit),
        raw: n.raw + (n.unit ?? ''),
      };
    });
}

// ── The words that belong to an amount ──────────────────────────────────────

const DELIMITER = /[,+;()/–—]|\s-\s|(?<!\p{L})(?:m[áa]s|plus|y|e|and|con|with|com|o|ou|or)(?!\p{L})/iu;

interface Words {
  /** Words before the amount, back to the previous one. */
  lead: string;
  /** The last part of them, after the last comma or "+". */
  near: string;
  /** Words behind the amount that name it ("$350 HOA"), not the next one. */
  tail: string;
  /** Everything up to the next amount, for "per month". */
  rest: string;
}

const LAST_FEATURE = /(?<!\p{L})(?:cochera|garage|garaje|garagem|vaga|parking|baulera|trastero|storage|muebles|furniture)\s*$/iu;
/** Said about the whole offer, not about the last amount. */
const SWAP_OFFER = /(?:acept|aceit|accept|estud|escuch|analiz|analis)\p{L}*\s+(?:\p{L}+\s+)?(?:permut\p{L}*|trades?|swaps?)/iu;

/**
 * Labels come before their amounts, or after them; one segment does not mix
 * the two. "Rent $2,400 deposit $900" and "$2,400 rent $900 deposit" differ
 * only in where the first and the last word stand.
 */
function wordsAround(text: string, spans: Span[], label: RegExp, leading = label): Words[] {
  const has = (s: string, names = label) => new RegExp(names.source, 'iu').test(s);
  const first = text.slice(0, spans[0]?.start);
  const last = text.slice(spans.at(-1)?.end);
  const labelsBehind = !has(first, leading) && has(last.split(DELIMITER)[0]!.replace(SWAP_OFFER, '').replace(LAST_FEATURE, ''));
  return spans.map((span, i) => {
    let lead = text.slice(spans[i - 1]?.end ?? 0, span.start);
    // Up to the first comma, those words belong to the amount before.
    if (labelsBehind && i > 0) lead = lead.slice(lead.split(DELIMITER)[0]!.length);
    const rest = text.slice(span.end, spans[i + 1]?.start);
    const [chunk, ...more] = rest.split(DELIMITER);
    const abutsNext = more.length === 0 && i + 1 < spans.length;
    // "$350 de expensas" is complete, whatever comes next.
    const own = labelsBehind || !abutsNext || /^\s*(?:de|of)\s/i.test(chunk!) ? chunk! : '';
    // "(aprox.)", and the ":" or dash that joins a label to its amount.
    const plain = lead.replace(/\([^()\d]*\)/g, ' ').replace(/(?<![\s:=~*_–—-])[\s:=~*_–—-]+$/, ' ');
    const near = plain.split(new RegExp(DELIMITER.source.replace('|con|with|com', ''), 'iu')).at(-1)!;
    return { lead: plain, near, tail: own, rest };
  });
}

// ── Price labels ────────────────────────────────────────────────────────────

const OF = '(?:\\s+(?:de|del|do|da|of|for)(?:\\s+(?:la|el|the))?(?!\\s*$)\\s+\\p{L}+)?';
/** Money that is not the price. The longest reading of the words comes first. */
const OTHER_MONEY = [
  // Charges, taxes and services.
  `expensas|exp\\.?(?=[\\s:]*$)|gastos|costos?|comunidad|mantenimiento|mant\\.|cuotas?|abl|ibi|predial|cond(?:om[ií]nio|\\.)?|iptu|tax(?:es)?|impuestos?|(?:\\p{L}+[ -])?fees?|hoa|(?:pet|parking|storage|garage|ground|lot|land) rent|honorarios|comisi[óo]n|comiss[ãa]o|commission|service charges?|charges?|ground rent|maintenance|utilities|bills|insurance|seguro|laudemio|(?:buyer['’]?s?['’]? )?premium|valor (?:de )?mercado|valor comercial|valor de tabela|launch price|market (?:value|price)|(?:first|1st|last) month|(?:primer|[úu]ltimo) mes|primeiro m[êe]s`,
  // "Est. $2,310/mo" is a mortgage estimate.
  `est(?:\\.|imated)?(?=[\\s:]*$)`,
  // Deposits and instalments.
  `(?:security )?dep[óo]sitos?${OF}|deposits?${OF}|down ?payment|payments?|pago inicial|enganche|fianza|reserva|se[ñn]a|sinal|cau[çc][ãa]o|garant[íi]a|anticipo|entrada|entry|apart(?:ado|a|e|e su lugar)|reserv(?:e|ation|ar)|saldo|balance|parcelas|mensualidad(?:es)?|presta[çc][õo]es|installments?|mortgage|hipoteca|financ\\p{L}*`,
  // What is taken in exchange.
  `(?:cambio|permut\\p{L}*|canje|troca|trade)(?:\\s+\\p{L}+){0,3}`,
  // Reductions and valuations.
  `descuento|desconto|discount|ahorr\\p{L}+|save|savings|bonus|credit|cash ?back|assessed\\s+\\p{L}+|appraised(?:\\s+\\p{L}+)?|aval[úu]o|tasaci[óo]n|valor (?:venal|catastral)|zestimate`,
  // What it earns now, and extras sold apart.
  `(?:actualmente|atualmente|currently|hoy|hoje)\\s+(?:se\\s+)?(?:alquil|alug|rent|let|arrend)\\p{L}*|(?:inquilino|inquilina|tenant)\\s+(?:paga|pays|paying)|alquilad[ao]|alugad[ao]|rentad[ao]|rented|tenanted|leased|rental (?:income|yield)|(?:renta|aluguel) garanti\\p{L}+|income|ingresos|yield|rentabilidad`,
  `(?:precio|price|valor|pre[çc]o)\\s+(?:de\\s+(?:la\\s+)?|da\\s+)?(?:cochera|garage|garaje|garagem|vaga|parking|baulera)|(?:cochera|garage|garaje|garagem|vaga|parking|baulera|trastero|storage|muebles|furniture)(?:\\s+(?:opcional|optional|aparte|extra|adicional))?(?=[\\s:]*$)`,
].join('|');
/** Where it stands, not what is paid: "casa en condominio", "condomínio fechado". */
const PLACE_KIND = '(?:en|em|in)\\s+(?:(?:un|una|um|a|la|el|o|the)\\s+)?(?:cond\\p{L}*|comunidad|reserva|barrio)(?:\\s+\\p{L}+)?|condom[ií]ni?o\\s+(?:fechado|cerrado|exclusivo|clube?)';
const WITHOUT = '(?:sin\\s|sem\\s|no\\s|without\\s|zero\\s|s/)\\s*(?:\\p{L}+\\s+)?(?:EXPENSE)|(?:EXPENSE)\\s+(?:(?:is|are|est[áa]n?|ya)\\s+)?(?:incl|paid)\\p{L}*';
const CUT = '(?:price\\s+)?(?:drop|cut|reduc\\p{L}+)|rebaj\\p{L}+|reducid[ao]|baj[óoa]|(?:was|before|previously|originally|original|old|former|regular(?:ly)?|normal(?:ly)?|usual(?:ly)?)(?:\\s+(?:price|asking|rent))?|op|era|antes|(?:(?:precio|pre[çc]o|valor)\\s+)?(?:anterior|normal|antig[uo]o?)|antig[uo]o? pre[çc]o';
const SALE = 'en venta|a la venta|venta|vendo|se vende|vende-se|vende|[àa] venda|venda|for sale|sale|selling';
const RENT = 'alquiler|alquilo|se alquila|alquila|aluguel|aluga-se|alugo|alugar|loca[cç][aã]o|arriendo|renta|rento|se renta|for rent|to rent|rent|lease|to let|let';
const ASKED = 'precios?|pre[çc]os?|prices?|sp|priced|asking|valor|value|importe|guide|offers (?:over|above|in excess of)|oieo|total';
/** Only right in front of the amount: "now $480,000", "por R$ 820.000". */
const NOW = '(?:now|ahora|agora|por|to|a|just|only|s[óo]lo|apenas)(?=\\s*$)';

const LABELS = new RegExp(
  [
    `(?<void>${PLACE_KIND}|${WITHOUT.replaceAll('EXPENSE', OTHER_MONEY)})`,
    `(?<now>(?:${CUT})\\s+(?:to|a|por|hasta)(?=\\s*$)|${NOW})`,
    `(?<cut>${CUT}|(?:de|from)(?=\\s*$))`,
    `(?<other>${OTHER_MONEY})`,
    `(?<asked>${ASKED})`,
    `(?<sale>${SALE})`,
    `(?<rent>${RENT})`,
  ]
    .map((p) => `(?<!\\p{L})${p.replace(/^(\(\?<\w+>)/, '$1(?:')}`.replace(/\)$/, '))'))
    .map((p) => `${p}(?!\\p{L})`)
    .join('|'),
  'giu',
);
/** "House for sale" in front of an amount is no label of it. */
const AMOUNT_LABEL = new RegExp(`(?<!\\p{L})(?:${OTHER_MONEY}|${ASKED})(?!\\p{L})`, 'iu');
const ANY_LABEL = new RegExp(`(?<!\\p{L})(?:${OTHER_MONEY}|${ASKED}|${SALE}|${RENT})(?!\\p{L})`, 'iu');
/** "casa con mantenimiento $…" has it; "Con expensas $… mensuales" is it. */
const HAVING = new RegExp(`(?<!\\p{L})(?:con|with|com|low|bajas?|baixo)\\s+(?:\\p{L}+\\s+)?(?:${OTHER_MONEY})[\\s:]*$`, 'iu');

const PER_AREA = /^[^\S\n]*(?:\/|por|per|el|the|an?)?[^\S\n]*(?:ha(?!\p{L})|hect[áa]reas?|acres?|m²|m2|sq|metros?|mts?|ft)(?!\p{L}*\p{L}{6})/iu;
const PER_PERSON = /^[^\S\n]*(?:pp(?:pw|pm|pcm)?|(?:per|por|\/)[^\S\n]*(?:person|persona|pessoa|cama|bed))(?!\p{L})/iu;
const PER_AREA_LEAD = /(?:por|per|del?|\/|x)[^\S\n]*(?:m²|m2|sq|metro|mt)[^\d]*$/iu;

const PERIODS: Array<[RentPeriod, string]> = [
  ['month', 'pcm|p\\.?/?m\\.?|mo|months?|monthly|mes(?:es)?|m[êe]s|mensua(?:l|les)|mensais|mensalmente'],
  ['week', 'p\\.?/?w\\.?|wk|weeks?|weekly|semanas?|semana(?:l|les)'],
  ['day', 'days?|daily|nights?|nightly|d[íi]as?|di[áa]ri[ao]s?|noches?|noites?|pernoite'],
  ['year', 'p\\.?a\\.?|yr|years?|yearly|annum|annual(?:ly)?|a[ñn]os?|anua(?:l|les)|ano|anuais'],
];
const JOIN = '^[^\\p{L}\\d/,;]*(?:/|per|calendar|a|al|ao|por|each|every|cada)?[^\\S\\n]*(?:calendar\\s+)?';

function periodOf({ near, rest }: Pick<Words, 'near' | 'rest'>): RentPeriod | undefined {
  for (const [period, names] of PERIODS) {
    if (new RegExp(`${JOIN}(?:${names})(?!\\p{L}|\\s*\\d{3})`, 'iu').test(rest)) return period;
  }
  // "55k yearly 450 sqft": no year of construction, as "2 years 100" could be.
  if (/^[^\p{L}\d/,;]*(?:yearly|annually|p\.a\.|(?:per|\/)\s*(?:year|yr|annum))(?!\p{L})/iu.test(rest)) return 'year';
  // "Diária R$ 450", "Monthly rent: £900", but not "a 5 minutos por día".
  for (const [period, names] of PERIODS) {
    if (new RegExp(`(?<![\\p{L}./])(?:${names})(?![\\p{L}.]|\\s*\\d)`, 'iu').test(near)) return period;
  }
  return undefined;
}

type Kind = 'other' | 'cut' | 'sale' | 'rent' | 'asked' | 'none';

interface PriceCandidate {
  value: number | undefined;
  mark: Mark;
  raw: string;
  kind: Kind;
  /** "por" or "to" stands right before it. */
  by?: boolean;
  /** Its words say that it replaced another price. */
  now?: boolean;
  /** Its words offer both a sale and a rental. */
  both: boolean;
  /** The label stands right at the amount, not somewhere in the sentence. */
  strong: boolean;
  total: boolean;
  /** Only a word like "garage" in front says that it is an extra. */
  weak?: boolean;
  period?: RentPeriod;
  line: number;
}

function offersBoth(lead: string): boolean {
  // "Venta o alquiler", not "en venta con renta de $ 800.000".
  const joined = (a: string, b: string) => `(?<!\\p{L})(?:${a})[\\s/]*(?:o|or|y|and|e|ou|u|&|-)?[\\s/]*(?:${b})(?!\\p{L})`;
  return new RegExp(`${joined(SALE, RENT)}|${joined(RENT, SALE)}`, 'iu').test(lead);
}

/** "2 car garage $450,000", "USD 98.000 cochera": also one more thing the home has. */
const FEATURE = /^(?:cochera|garage|garaje|garagem|vaga|parking|baulera|trastero|storage|muebles|furniture)$/iu;
/** "acepta permuta USD 98.000", but not "acepta permuta hasta USD 50.000". */
const TAKES_SWAP = /(?:acept|aceit|accept|estud|escuch|analiz|analis)\p{L}*\s+(?:\p{L}+\s+)?(?:permut\p{L}*|trade|swap)(?:\s+(?!(?:hasta|at[ée]|por|de|menor|up|to|for|worth|expensas|cond\p{L}*|iptu|hoa|gastos|fees?)(?!\p{L}))\p{L}+){0,3}\s*$/iu;

function labelOf(words: Words): Pick<PriceCandidate, 'kind' | 'strong' | 'total' | 'now' | 'weak'> {
  const { lead, near, tail, rest } = words;
  const find = (s: string) =>
    [...s.matchAll(LABELS)].map((m) => ({
      kind: Object.entries(m.groups!).find(([, v]) => v !== undefined)![0],
      word: m[0],
      gap: s.slice(m.index + m[0].length).trim(),
      before: s.slice(0, m.index),
    }));
  const total = /(?<!\p{L})total(?!\p{L})/iu.test(near);
  // "£650 pcm inc bills", "USD 98.000 acepta permuta": more about the same amount.
  const next = find(tail.replace(/(?<!\p{L})(?:incl?|including|includes|incluye|incluyendo|inclui|incluindo|(?:acept|aceit|accept|estud|escuch|analiz|analis)\p{L}*)(?!\p{L}).*/iu, '')).find(
    // "USD 38.000 anticipo 50%": that label has its own number.
    (l) => l.kind !== 'void' && !/^:?\s*(?:de\s+)?\d+\s*(?:%|mes|month)/i.test(l.gap),
  );
  const forSale = next?.kind;
  const named = (kind: string | undefined): Kind | undefined =>
    kind === 'now' ? 'asked' : kind === 'void' ? undefined : (kind as Kind | undefined);

  const nearby = find(near).filter((l) => l.kind !== 'void');
  // "alugado por R$ 2.000", "fianza de 900 €": the word before says what the
  // amount is, and "por" or "just" alone says nothing.
  const joiner = /^(?:de|from|por|to|a|just|only|s[óo]lo|apenas)$/iu.test(nearby.at(-1)?.word ?? '');
  const close =
    joiner || (nearby.at(-1)?.kind === 'now' && nearby.at(-2)?.kind === 'other')
      ? (nearby.at(-2) ?? (nearby.at(-1)!.kind === 'cut' ? nearby.at(-1) : undefined))
      : nearby.at(-1);
  if (close?.kind === 'other') {
    const having = HAVING.test(near);
    const period = periodOf(words);
    if (having && (forSale === 'sale' || forSale === 'rent')) return { kind: forSale, strong: false, total };
    const before = find(lead.slice(0, lead.length - near.length) + near).filter((l) => l.kind === 'sale' || l.kind === 'rent').at(-1);
    if (having && before && (period == null || before.kind === 'rent')) return { kind: named(before.kind)!, strong: false, total };
    return { kind: 'other', strong: true, total, weak: FEATURE.test(close.word.trim()) || TAKES_SWAP.test(near) || /\d/.test(close.gap) };
  }
  if (close?.kind === 'cut') return { kind: 'cut', strong: !/^(?:de|from)$/i.test(close.word), total };
  // Struck through in a chat: "~$ 95.000~ $ 90.000".
  if (/^~/.test(rest)) return { kind: 'cut', strong: true, total };
  // "36x de R$ 499", "AED 7,900 x 12 cheques"
  if (/\d\s*x\s*(?:de|of)?\s*$/i.test(lead) || /^\s*x\s*\d/i.test(rest)) return { kind: 'other', strong: true, total };
  const behind = named(forSale);
  // "For rent £4,917 security deposit": what stands at the amount wins.
  if (behind === 'other' && close?.kind !== 'asked' && close?.kind !== 'now') {
    return { kind: 'other', strong: true, total, weak: FEATURE.test(next!.word.trim()) || /\d/.test(next!.before) };
  }
  if (behind === 'cut' || /^[\s.-]*off(?!\p{L})/iu.test(tail)) return { kind: 'cut', strong: true, total };
  if (close) return { kind: named(close.kind)!, now: close.kind === 'now' && /\s/.test(close.word), strong: /^(?:por|for|at|en|a|de|:|is|es|é)?$/iu.test(close.gap) || close.kind === 'asked', total };
  if (behind) return { kind: behind, strong: true, total };
  // Farther back in the same sentence: "Venta en Av. Santa Fe 3500, USD 120.000".
  const far = find(lead).filter((l) => l.kind === 'sale' || l.kind === 'rent' || l.kind === 'asked').at(-1);
  return { kind: named(far?.kind) ?? 'none', strong: false, total };
}

const CHEQUES = /(?<![\p{L}\d])(?:\d{1,2}|one|two|three|four|six|twelve|single)[^\S\n]*(?:cheques?|chqs?)(?!\p{L})/iu;
const FOR_SALE = new RegExp(`(?<!\\p{L})(?:${SALE})(?!\\p{L})`, 'iu');

/** Then no amount in the text is the price. */
const PRICE_ON_REQUEST =
  /(?<!\p{L})(?:(?:precio|valor|pre[çc]o|price)\s+(?:a\s+|sob\s+|on\s+|upon\s+)?(?:consultar|consulta|convenir|combinar|request|application)|consult[ae]r?\s+(?:el\s+|o\s+)?(?:precio|valor|pre[çc]o)|sob consulta|(?:call|ask|contact(?: us| agent)?|enquire|inquire) for (?:the )?pric\p{L}+|poa)(?!\p{L})/iu;
const PERIOD_OF_PREVIOUS = new RegExp(
  `^[^\\S\\n]*(?:/|per|por|al|ao)[^\\S\\n]*(?:${PERIODS.map(([, names]) => names).join('|')})(?!\\p{L})`,
  'iu',
);
/** "s/expensas" is "sin expensas". */
const WITHOUT_FEE = /(?<!\p{L})s\/[^\S\n]*(?=(?:expensas|exp\.?|gastos|comisi[óo]n|condom[ií]nio|iptu)(?!\p{L}))/giu;
/** "Expensas ($60.000)": the bracket holds the fee. */
const FEE_IN_BRACKETS = /(?<!\p{L})(expensas|gastos|condom[ií]nio|iptu|abl|hoa|fees?)[^\S\n]*\((?=[^\d()\n]{0,5}\d)/giu;

function priceCandidates(pasted: string): PriceCandidate[] {
  const text = pasted.replace(WITHOUT_FEE, 'sin ').replace(FEE_IN_BRACKETS, '$1 ');
  const out: PriceCandidate[] = [];
  for (const segment of segments(text)) {
    const money = moneyIn(segment.text);
    const words = wordsAround(segment.text, money, ANY_LABEL, AMOUNT_LABEL);
    const own = money.map((m, i): PriceCandidate | undefined => {
      const w = { ...words[i]! };
      if (i > 0) {
        // "HOA $250/month - USD 450,000": the month belongs to the first.
        w.lead = w.lead.replace(PERIOD_OF_PREVIOUS, ' ');
        if (w.near.length > w.lead.length) w.near = w.lead;
      }
      if (PER_AREA.test(w.rest) || PER_AREA_LEAD.test(w.near) || PER_PERSON.test(w.rest)) return undefined;
      return { ...labelOf(w), both: offersBoth(w.lead), by: /(?<!\p{L})(?:por|to)\s*$/iu.test(w.near), value: m.value, mark: m.mark, raw: m.raw, period: periodOf(w), line: segment.line };
    });
    own.forEach((c, i) => {
      if (!c) return;
      // "Cochera: USD 15.000" says so outright.
      if (/:\s*$/.test(segment.text.slice(0, money[i]!.start))) c.weak = false;
      const previous = own[i - 1];
      const between = previous && segment.text.slice(money[i - 1]!.end, money[i]!.start);
      if (previous && money[i - 1]!.low) {
        // The lower end is the price; the words behind the upper end are about both.
        previous.kind = c.kind === 'other' ? 'other' : previous.kind === 'cut' ? 'none' : previous.kind;
        previous.period ??= c.period;
        c.kind = 'other';
      } else if (previous && between != null && previous.value && c.value) {
        // "from 420,000 to 389,900" went down; "from 300,000 to 500,000" is a range.
        if (/^\s*(?:a|to|por|→|->|=>)\s*(?:just|only|s[óo]lo|apenas)?\s*$/iu.test(between) && previous.mark === c.mark) {
          // "reduced $10,100 to $314,900" went down by the first amount.
          const down = c.value < previous.value || (previous.kind === 'cut' && previous.strong);
          previous.kind = down ? 'cut' : previous.kind === 'cut' ? 'none' : previous.kind;
          c.kind = down ? 'asked' : 'other';
        }
        // The same price in a second currency.
        if (/^[\s(/≈~=]*(?:o|or|ó|u|ou|aprox\.?|approx\.?)?[\s(≈~=]*$/iu.test(between) && previous.mark !== c.mark) {
          // Next to a fee it may be the price as well: "expensas $ 50.000 USD 98.000".
          c.weak = c.kind === 'none' && previous.kind === 'other';
          c.kind = 'other';
        }
      }
      out.push(c);
    });
  }
  // "De: R$ 530.000" above "Por: R$ 499.000"
  out.forEach((c, i) => {
    const previous = out[i - 1];
    if (c.by && previous?.kind === 'cut' && previous.mark === c.mark && c.value! < previous.value!) c.kind = 'asked';
  });
  // The UAE pays a year's rent in cheques: "AED 95,000 / 4 cheques".
  if (CHEQUES.test(text) && !FOR_SALE.test(text)) {
    for (const c of out) if (c.mark === 'AED' && c.kind !== 'other' && c.kind !== 'cut') c.period ??= 'year';
  }
  // With no other amount for the price, the garage in front was not for sale by itself.
  if (!PRICE_ON_REQUEST.test(text) && !out.some((c) => c.kind !== 'other' && c.kind !== 'cut')) for (const c of out) if (c.weak) c.kind = 'none';
  // A lone "de"/"from" names no old price without the new one behind it.
  if (!out.some((c) => c.kind === 'asked')) for (const c of out) if (c.kind === 'cut' && !c.strong) c.kind = 'none';
  return out;
}

export interface PastedPrice {
  value: number;
  mark: Mark;
}

const same = (c: PriceCandidate[]) => new Set(c.map((x) => `${x.value} ${x.mark}`)).size === 1;

/** A home costs more than anything else its listing names; a far smaller pick is an extra. */
function choosePrice(all: PriceCandidate[], operation: ScrapedListing['operationType']): PriceCandidate | undefined {
  const chosen = pickPrice(all, operation);
  const dwarfed =
    operation !== 'temporary' &&
    all.some((c) => (operation !== 'rent' || c.period === 'month') && c.kind !== 'other' && c.kind !== 'cut' && c.mark === chosen?.mark && c.value! > chosen.value! * 5);
  return dwarfed ? undefined : chosen;
}

function pickPrice(all: PriceCandidate[], operation: ScrapedListing['operationType']): PriceCandidate | undefined {
  let open = all.filter((c) => c.kind !== 'other' && c.kind !== 'cut').map((c) => ({ ...c }));
  if (operation === 'sale') open = open.filter((c) => c.period == null);
  else if (operation !== 'temporary') {
    // "AED 72,000 annually, 1 cheque AED 70,000": both are for the year.
    const longer = open.filter((c) => c.period === 'year' || c.period === 'week');
    open = open.filter((c) => c.period != null || !longer.some((o) => c.value! < o.value! * 2 && o.value! < c.value! * 2));
    // Rents are shown per month, and the form has no other period.
    open = open.filter((c) => c.period == null || c.period === 'month');
    if (operation === 'rent' && open.some((c) => c.period === 'month') && !open.some((c) => c.strong && c.period == null)) {
      open = open.filter((c) => c.period === 'month');
    }
  }
  if (operation === 'temporary' && open.some((c) => c.period)) {
    // The nightly price, not the package or the week.
    const period = open.some((c) => c.period === 'day') ? 'day' : open.find((c) => c.period)!.period;
    open = open.filter((c) => c.period === period);
  }
  // A total of a rental adds the charges, or everything due on the first day.
  if (operation === 'rent' && open.some((c) => !c.total)) open = open.filter((c) => !c.total);
  // "de 3.900.000 bajó a 3.600.000"
  if (open.some((c) => c.now)) open = open.filter((c) => c.now);
  const smallest = operation === 'sale' ? 1000 : 20;
  // "$2.3 something": a magnitude that is not understood, so no other amount may stand in.
  if (open.some((c) => c.value == null || (c.value < smallest && /[.,]\d{1,2}(?!\d)/.test(c.raw)))) return undefined;
  open = open.filter((c) => c.value! >= smallest);

  const wanted = operation === 'sale' ? 'sale' : 'rent';
  // "Venta o alquiler USD 90.000": the sentence offers both, whichever comes last.
  for (const c of open) if (operation && c.both) Object.assign(c, { kind: wanted, strong: false });
  const labelled = open.filter((c) => c.kind === 'asked' || (operation ? c.kind === wanted : c.kind !== 'none'));
  for (const strong of [true, false]) {
    let tier = labelled.filter((c) => c.strong === strong);
    // "por 365.000 €, garaje incluido (valor 20.000 €)"
    if (operation === 'sale') tier = tier.filter((c) => !tier.some((o) => o.mark === c.mark && o.value! > c.value! * 5));
    if (tier.length === 0) continue;
    if (same(tier)) return tier[0];
    const total = operation === 'sale' ? tier.filter((c) => c.total) : tier.filter((c) => c.kind === wanted);
    return total.length > 0 && same(total) ? total[0] : undefined;
  }

  // "Se vende PH con renta USD 150.000": the only amount there is.
  if (operation === 'sale' && all.length === 1 && open[0]?.kind === 'rent') return open[0];

  const plain = open.filter((c) => c.kind === 'none');
  if (plain.length === 0) return undefined;
  if (same(plain)) return plain[0];
  // The headline amount. One that is smaller than a later one is some extra.
  const [first, ...others] = plain;
  return first!.line < 3 && others.every((c) => first!.value! >= c.value!) ? first : undefined;
}

export interface PriceReading {
  price?: PastedPrice;
  /** Whether the text has any amount with a currency mark. */
  hasAmounts: boolean;
  /** The amount of this value that may be the price, for one that a model picked. */
  offered(value: number): PastedPrice | undefined;
}

/**
 * What the period of the asking price says about the offer. A monthly charge, a
 * mortgage estimate or what a tenant pays next to a sale price says nothing.
 */
export function operationFromPeriod(text: string): ScrapedListing['operationType'] {
  const asked = priceCandidates(text).filter((c) => c.value && c.kind !== 'other' && c.kind !== 'cut');
  const period = asked.find(
    (c) => c.period != null && !asked.some((o) => o.period == null && o.value! > c.value! * 10),
  )?.period;
  return period && (period === 'day' ? 'temporary' : 'rent');
}

/** The period the text gives to an amount of this value: "AED 95,000 per year". */
export function periodOfAmount(text: string, value: number): RentPeriod | undefined {
  return priceCandidates(text).find((c) => c.value === value && c.period != null)?.period;
}

/** The ISO code of a mark as a page writes it ("€", "US$", "MN"); a bare "$" is `dollar`. */
export function currencyOf(mark: string | undefined, dollar?: string): string | undefined {
  const raw = mark?.trim();
  if (!raw) return undefined;
  if (/^MN$/i.test(raw)) return 'MXN';
  const known = MARKS.find(([, pattern]) => new RegExp(`^(?:${pattern})$`, 'iu').test(raw))?.[0];
  if (known === '$' || known === 'pesos') return dollar;
  if (known) return known === '?$' ? undefined : known;
  return /^[a-z]{3}$/i.test(raw) ? raw.toUpperCase() : undefined;
}

/**
 * The price block of a portal page: "U$D 120.000", "£450 pw (£1,950 pcm)",
 * "AED 95,000 Yearly". The monthly amount wins when there are several.
 */
export function readPortalPrice(
  html: string | undefined,
  dollar?: string,
): Pick<ScrapedListing, 'priceCents' | 'currency' | 'pricePeriod'> {
  const text = withoutTags(html?.slice(0, 5_000) ?? '')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 300)
    // French and Portuguese pages group with spaces: "1 250 000 €".
    .replace(/(?<![\d.,])\d{1,3}(?: \d{3})+(?! ?\d|[.,]\d{3})/g, (n) => n.replaceAll(' ', ''));
  if (!text) return {};
  const money = moneyIn(text);
  const words = wordsAround(text, money, ANY_LABEL, AMOUNT_LABEL);
  const all = money.map((m, i) => ({ value: m.value, mark: m.mark as string | undefined, period: periodOf(words[i]!) }));
  if (all.length === 0) {
    const number = text.match(new RegExp(NUMBER, 'iu'));
    const rest = number ? text.slice(number.index! + number[0].length) : '';
    all.push({ value: number ? parseAmount(number[1]!, number[2]) : undefined, mark: undefined, period: periodOf({ near: '', rest }) });
  }
  const price = all.find((p) => p.value && p.period === 'month') ?? all.find((p) => p.value);
  if (!price) return {};
  return { priceCents: Math.round(price.value! * 100), currency: currencyOf(price.mark, dollar), pricePeriod: price.period };
}

export function readPrice(text: string, operation: ScrapedListing['operationType']): PriceReading {
  const all = priceCandidates(text);
  const chosen = choosePrice(all, operation);
  return {
    price: chosen && { value: chosen.value!, mark: chosen.mark },
    hasAmounts: all.length > 0,
    offered: (value) => {
      const same = all.filter((c) => c.value === value);
      const match = same.find((c) => choosePrice([c], operation));
      return match && { value, mark: match.mark };
    },
  };
}

// ── Areas ───────────────────────────────────────────────────────────────────

const AREA =
  /(?<![\p{L}\d.,/]|\d\s?x\s?)(\d(?:[\d.,]*\d)?)[^\S\n]*(?:(m²|m2|mts?\.?[^\S\n]?[²2]|sqm|sq\.?\s*m(?:et(?:er|re)s?)?|metros?\s*[cq]uadrados?|metros(?=\s+(?:de\s+)?(?:constru|cubiert|[úu]til|edificad)))|sq\.?\s*ft|sqft|sf|ft²|square\s*f(?:ee|oo)t|pies\s*cuadrados?)(?![\p{L}\d])/giu;
const LOT = 'lote?s?|terreno|parcela|plot|land|semi ?cubiert[ao]s?|des[cu]+biert[ao]s?|descobert[ao]s?|outdoor|exterior|comun(?:es)?|common|quintal|frente|fondo';
const YARD = 'balc[óo](?:n|ny|nes)|balc[ãa]o|balcony|patio|jard[íi]n|jardim|garden|yard|terra[zç]a|terraço|terrace|varanda|deck|roof(?: ?garden| ?top)?|cochera|garaje|garage|garagem|baulera|trastero|storage|s[óo]tano|basement|pileta|piscina|pool|amenities|living(?! area| space)|dormitorio|bedroom|cocina|kitchen|sala(?!\\s+comerci)|sal[óo]n|comedor|quarto|su[íi]te|room';
const BUILT = 'cub\\.?|cubiert[ao]s?|cobert[ao]s?|constru\\p{L}+|const\\.|edificad[ao]s?|built(?:[- ]?up)?|bua|living (?:area|space)|privativ[ao]s?|floor area|covered|heated';
const USEFUL = 'interior(?:es)?|internal|[úu]t(?:il|iles|eis)|habitables?|carpet area';

const RATE_MARK = new RegExp(`(?<!\\d[^\\S\\n]*)(?:${MARKS.map(([, pattern]) => pattern).join('|')})[^\\S\\n]*$`, 'iu');

type AreaKind = 'lot' | 'yard' | 'built' | 'useful' | 'total' | 'none';
const AREA_LABELS = new RegExp(
  `(?<!\\p{L})(?:(?<lot>${LOT})|(?<yard>${YARD})|(?<built>${BUILT})|(?<useful>${USEFUL})|(?<total>tot\\.?|totale?s?|totais))(?!\\p{L})`,
  'giu',
);

/** These can be as large as a home. */
const GROUNDS = /^(?:patio|jard|garden|yard|terra|deck|roof|basement|s[óo]tano)/iu;

function areaKind({ near, tail }: Words): { kind: AreaKind; weak?: boolean } {
  const find = (s: string) =>
    [...s.matchAll(AREA_LABELS)].map((m) => ({
      kind: Object.entries(m.groups!).find(([, v]) => v !== undefined)![0] as AreaKind,
      before: s.slice(0, m.index),
      after: s.slice(m.index + m[0].length),
      word: m[0],
    }));
  // Behind the number the label follows at once: "85 m2 cubiertos", "180 m2 de terreno".
  // In "70 m² 1 cochera" the 1 belongs to the parking.
  const behind = find(tail).filter(
    (l) => l.before.trim().split(/\s+/).length <= 3 && !(l.kind === 'yard' && /\d\s*$/.test(l.before)),
  )[0];
  // A room or a balcony is named right beside its size; "PH con patio" is not.
  const ahead = find(near)
    .filter((l) => l.kind !== 'yard' || (/^\s*(?:\p{L}+\s+)?(?:de|of|:)?\s*$/iu.test(l.after) && !/\d[\s-]*$/.test(l.before)))
    .at(-1);
  // "85 m2 patio y terraza" lists what comes next; "8 m2 de patio" is its size.
  const joined = behind ? /^\s*(?:de|of)\s/iu.test(behind.before) : /(?:de|of|:)\s*$/iu.test(near);
  const beside = (l: { after: string } | undefined) => l != null && /^\s*(?:de|of|:)?\s*$/iu.test(l.after);
  // "quintal 200 m² garagem" is the yard's size, "jardín 500 m2" the garden's.
  if (!joined && behind?.kind === 'yard' && ahead?.kind === 'lot' && beside(ahead)) return { kind: 'lot' };
  const grounds = beside(ahead) && GROUNDS.test(ahead!.word);
  const weak = (behind ?? ahead)?.kind === 'yard' && !joined && !grounds;
  return { kind: behind?.kind ?? ahead?.kind ?? 'none', weak };
}

/** The floor area in m²; for land, that of the lot. */
export function readAreaM2(text: string, isLand: boolean): number | undefined {
  const found = areasIn(text);
  const pick = (...kinds: AreaKind[]) => {
    const of = found.filter((a) => kinds.includes(a.kind));
    // "1,250 sq ft (116 m²)" is one area.
    return of.length > 0 && of.every((a) => sameArea(a.value, of[0]!.value)) ? of[0]!.value : undefined;
  };
  if (isLand) return pick('lot', 'none', 'total');
  if (found.some((a) => a.kind === 'built')) return pick('built');
  if (found.some((a) => a.kind === 'useful')) return pick('useful');
  return pick('none', 'total');
}

/** Whether an area a model picked is one the text gives for the home, or the text gives none. */
export function isOfferedArea(text: string, isLand: boolean, m2: number): boolean {
  const found = areasIn(text);
  return (
    found.length === 0 ||
    found.some((a) => a.kind !== 'yard' && (isLand || a.kind !== 'lot') && sameArea(a.value, m2))
  );
}

function sameArea(a: number, b: number): boolean {
  return Math.abs(a / b - 1) < 0.02;
}

function areasIn(text: string): Array<{ value: number; kind: AreaKind }> {
  const found: Array<{ value: number; kind: AreaKind; weak?: boolean; alone?: boolean }> = [];
  for (const { text: segment } of segments(text)) {
    const spans = [...segment.matchAll(AREA)].map((m) => ({ start: m.index, end: m.index + m[0].length, raw: m[1]!, metric: m[2] != null }));
    const words = wordsAround(segment, spans, AREA_LABELS);
    const alone = segment.length < 80 && segment.replace(AREA, ' ').split(/\s+/).filter(Boolean).length < 4;
    spans.forEach((span, i) => {
      // "USD 2.500 m2" is a rate, but not the area in "95.000 € 60 m²".
      if (RATE_MARK.test(segment.slice(Math.max(0, span.start - 40), span.start))) return;
      const value = parseAmount(span.raw);
      if (!value) return;
      found.push({ value: span.metric ? Math.round(value * 100) / 100 : sqftToM2(value), ...areaKind(words[i]!), alone });
    });
  }
  // The only size in a run of facts is the home's: "3 amb 85 m2 patio USD 135.000".
  // A short line of its own, "Private 130 sq ft patio", means what it says.
  if (found.every((a) => a.kind === 'yard')) {
    // In "180 m2 patio 60 m2 cochera" that is the first of them.
    const [home] = found;
    if (home?.weak && !home.alone && home.value >= 35) home.kind = 'none';
  }
  return found;
}
