import { expect, it } from 'vitest';
import { sqftToM2 } from '@reeltor/listings/markets';
import { parseListingTextRegex } from '../../src/scrapers/parse-listing-text';

// Listings put together from random lines in random order. Whatever the order,
// a field is right or empty. PASTED_LISTINGS=50000 runs a longer search.
const COUNT = Number(process.env.PASTED_LISTINGS ?? 4000);

type Lang = 'en' | 'es' | 'pt';
interface Rng {
  int(min: number, max: number): number;
  chance(p: number): boolean;
  pick<T>(items: readonly T[]): T;
  shuffle<T>(items: T[]): T[];
}

/** mulberry32: the same seed always writes the same listing. */
function random(seed: number): Rng {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(next() * (max - min + 1));
  return {
    int,
    chance: (p) => next() < p,
    pick: (items) => items[int(0, items.length - 1)]!,
    shuffle: (items) => {
      for (let i = items.length - 1; i > 0; i--) {
        const j = int(0, i);
        [items[i], items[j]] = [items[j]!, items[i]!];
      }
      return items;
    },
  };
}

interface Market {
  langs: Lang[];
  /** Thousands separator. */
  sep: '.' | ',';
  currencies: Array<{ code: string; marks: string[]; sale: [number, number]; rent: [number, number] }>;
  feet?: boolean;
}

const USD = ['USD {}', 'US$ {}', 'US${}', '{} USD'];
const MARKETS: Record<string, Market> = {
  AR: {
    langs: ['es', 'es', 'en'],
    sep: '.',
    currencies: [
      { code: 'USD', marks: [...USD, 'U$S {}', 'USD{}', '{} dólares'], sale: [60, 900], rent: [1, 4] },
      { code: 'ARS', marks: ['$ {}', '${}', 'ARS {}', '{} pesos', '$ {}.-'], sale: [50_000, 900_000], rent: [300, 3000] },
    ],
  },
  MX: {
    langs: ['es', 'es', 'en'],
    sep: ',',
    currencies: [
      { code: 'MXN', marks: ['${}', '$ {}', '${} MXN', 'MXN {}', '${} M.N.', '{} pesos'], sale: [900, 19_000], rent: [6, 90] },
      { code: 'USD', marks: ['USD ${}', '${} USD', '{} dólares'], sale: [60, 900], rent: [1, 4] },
    ],
  },
  US: { langs: ['en', 'en', 'es'], sep: ',', feet: true, currencies: [{ code: 'USD', marks: ['${}', '$ {}', 'US${}', '${} USD'], sale: [90, 2500], rent: [1, 9] }] },
  BR: { langs: ['pt', 'pt', 'en'], sep: '.', currencies: [{ code: 'BRL', marks: ['R$ {}', 'R${}', 'R$ {},00', '{} reais'], sale: [150, 9000], rent: [1, 30] }] },
  ES: { langs: ['es', 'es', 'en'], sep: '.', currencies: [{ code: 'EUR', marks: ['{} €', '{}€', '€ {}', '{} euros', 'EUR {}'], sale: [70, 2500], rent: [1, 6] }] },
  UAE: { langs: ['en'], sep: ',', feet: true, currencies: [{ code: 'AED', marks: ['AED {}', '{} AED', 'Dhs {}', 'AED{}'], sale: [400, 9000], rent: [3, 14] }] },
  UK: { langs: ['en'], sep: ',', feet: true, currencies: [{ code: 'GBP', marks: ['£{}', '£ {}', 'GBP {}'], sale: [90, 2500], rent: [1, 6] }] },
};

// "{}" is the amount, "{o}" the old price, "{w}" the weekly rent.
const PRICE: Record<'sale' | 'rent', Record<Lang, string[]>> = {
  sale: {
    en: ['{}', 'Price: {}', 'Asking price {}', 'Price\n{}', 'List price: {} (negotiable)', 'Offered at {}', 'Guide price {}', 'Priced at {}', 'For sale: {}', 'Total price {}', 'Was {o}, now {}', 'Price reduced from {o} to {}', 'Reduced to {}', 'Previously {o}, now {}', 'Selling for {} ono'],
    es: ['{}', 'Precio: {}', 'Precio {}', 'Precio de venta: {}', 'Precio\n{}', 'Valor: {}', 'Precio total: {}', 'Venta: {}', 'Se vende por {}', 'Precio {} (escucho ofertas)', 'Antes {o}, ahora {}', 'Rebajado de {o} a {}', 'Precio anterior {o}. Precio actual {}', 'Precio final {}', 'Valor de venta {} negociable'],
    pt: ['{}', 'Preço: {}', 'Valor: {}', 'Valor de venda: {}', 'Preço\n{}', 'Venda: {}', 'Valor total {}', 'De {o} por {}', 'Antes {o}, agora {}', 'Vendo por {}', 'Preço {} (aceita proposta)', 'Preço de venda {}'],
  },
  rent: {
    en: ['{}', 'Rent: {}', 'Rent {} per month', '{}/month', '{} pcm', 'Price: {} monthly', 'Monthly rent: {}', 'Rent\n{}', '{w} pw ({} pcm)', '{w} per week / {} per month', 'Asking rent {}', 'Now {} per month'],
    es: ['{}', 'Alquiler: {}', 'Alquiler {} por mes', '{} mensuales', '{}/mes', 'Precio: {} al mes', 'Alquiler mensual: {}', 'Valor del alquiler {}', 'Precio\n{}', 'Renta mensual {}'],
    pt: ['{}', 'Aluguel: {}', 'Aluguel {} por mês', '{}/mês', 'Valor do aluguel: {}', 'Aluguel mensal {}', 'Aluguel\n{}', 'Valor: {} mensais'],
  },
};

const CHARGES: Record<Lang, string[]> = {
  en: ['HOA {}/mo', 'HOA: {}', 'HOA fees of {} per month', 'Service charge: {}', 'Service charge\n{}', 'Annual service charges {}', 'Property taxes {}/yr', 'Property tax: {}', 'Council tax {} per year', 'Ground rent {} pa', 'Maintenance fee {}', '{} HOA', '{} monthly maintenance', 'Pet fee {}', 'Admin fee: {}', 'Estimated utilities {}', 'Agency fee {}'],
  es: ['Expensas {}', 'Expensas: {}', 'Expensas\n{}', 'Expensas mensuales {}', 'Expensas aprox. {}', 'Expensas (aprox.): {}', 'Exp. {}', '+ expensas {}', '{} de expensas', 'Gastos de comunidad {}', 'Gastos de comunidad: {} al mes', 'Comunidad {}/mes', 'IBI {}', 'IBI: {} al año', 'Mantenimiento: {}', 'Mantenimiento mensual de {}', 'Cuota de mantenimiento {}', 'Predial anual {}', 'ABL {}', 'Honorarios {}', 'Las expensas son {}'],
  pt: ['Condomínio {}', 'Condomínio: {}', 'Condomínio\n{}', 'Condomínio mensal {}', 'Condomínio aproximado {}', 'Taxa de condomínio {}', 'Valor do condomínio: {}', 'IPTU {}', 'IPTU anual: {}', 'IPTU mensal de {}', '+ condomínio {}', '{} de condomínio', 'Seguro incêndio {}'],
};
const DEPOSITS: Record<'sale' | 'rent', Record<Lang, string[]>> = {
  sale: {
    en: ['Down payment {}', '{} down payment', 'Deposit: {}', 'Reservation deposit of {}', 'Estimated mortgage {} per month', 'Price cut {}!', 'Price reduced by {}', '{} off'],
    es: ['Anticipo {}', 'Anticipo de {} y cuotas', 'Enganche: {}', 'Enganche desde {}', 'Apartado {}', 'Aparta con {}', 'Reserva {}', 'Seña: {}', 'Entrada de {}', 'Descuento de {} por pago contado', 'Hipoteca desde {} al mes'],
    pt: ['Entrada {}', 'Entrada de {} + parcelas', 'Sinal: {}', 'Desconto de {} à vista', 'Parcelas de {}'],
  },
  rent: {
    en: ['Deposit {}', 'Security deposit: {}', '{} security deposit', 'Refundable deposit of {}', 'Holding deposit {}', 'Move-in fee: {}'],
    es: ['Depósito {}', 'Depósito de garantía: {}', 'Fianza {}', 'Fianza: {}', 'Fianza de {}', 'Depósito en garantía {}', '{} de depósito'],
    pt: ['Caução {}', 'Caução: {}', 'Depósito caução de {}', 'Depósito {}'],
  },
};

const BUILT: Record<Lang, string[]> = {
  en: ['{} living area', 'Living area: {}', 'Built-up {}', 'Built-up area: {}', 'BUA {}', '{} built', 'Interior: {}', 'Floor area {}', '{} of living space'],
  es: ['{} cubiertos', 'Superficie cubierta: {}', 'Construidos: {}', '{} construidos', '{} de construcción', 'Superficie construida {}', 'Sup. cubierta {}', '{} útiles'],
  pt: ['{} de área construída', 'Área construída: {}', 'Área útil {}', '{} privativos', 'Área privativa: {}', '{} construídos'],
};
const PLAIN_AREA: Record<Lang, string[]> = { en: ['{}', 'Size: {}', 'Area: {}'], es: ['{}', 'Superficie: {}', 'Superficie total {}'], pt: ['{}', 'Área: {}', 'Área total: {}'] };
const LOT: Record<Lang, string[]> = {
  en: ['Lot size: {}', '{} lot', 'Plot {}', 'Plot area: {}', 'Lot\n{}', 'On a {} plot', 'Set on {} of land'],
  es: ['Terreno: {}', '{} de terreno', 'Lote {}', 'Lote de {}', 'Parcela: {}', 'Parcela de {}', 'Superficie de terreno {}', 'Terreno\n{}'],
  pt: ['Terreno: {}', '{} de terreno', 'Terreno de {}', 'Área do terreno: {}', 'Lote de {}'],
};
const OUTSIDE: Record<Lang, string[]> = {
  en: ['Balcony {}', '{} terrace', 'Garden of {}', 'Balcony: {}', 'Private {} patio'],
  es: ['Balcón de {}', 'Patio {}', 'Terraza de {}', '{} de jardín', 'Balcón: {}', 'Terraza privada de {}'],
  pt: ['Varanda de {}', 'Varanda: {}', 'Quintal de {}', '{} de jardim'],
};
const BEDS: Record<Lang, string[]> = {
  en: ['{} bedrooms', '{} beds', 'Bedrooms: {}', '{}BR', '{} bed', 'Bedrooms\n{}'],
  es: ['{} dormitorios', 'Dormitorios: {}', '{} habitaciones', '{} recámaras', '{} dorm.', '{} hab.'],
  pt: ['{} quartos', 'Quartos: {}', '{} dormitórios', '{} quartos (1 suíte)'],
};
const BATHS: Record<Lang, string[]> = {
  en: ['{} baths', 'Bathrooms: {}', '{}.5 baths', '{} bathrooms'],
  es: ['{} baños', 'Baños: {}', '{}.5 baños', '{} baños completos'],
  pt: ['{} banheiros', 'Banheiros: {}'],
};
const NOISE: Record<Lang, string[]> = {
  en: ['Built in 1998', 'Call 555 0142 7788', 'WhatsApp +44 20 7946 0958', 'Available from 12/03/2026', 'Ref 884512', '5 min to the station', 'Open house Sat 12-2', '1420 Elm St', 'Unit 1204, Tower 3', '2 parking spaces', 'Pets allowed', 'Corner lot', 'Home office', '24h security', 'Floor 8 of 12', 'EPC rating C', 'Listed 03/2026'],
  es: ['Av. Santa Fe 3500', 'Construido en 2015', 'Tel. 11 5555-0142', 'WhatsApp +54 9 11 5555 0142', 'Cod. 884512', 'Disponible 01/03/2026', 'A 5 cuadras del subte', 'Calle México 1200, piso 3', '2 cocheras', 'Apto crédito', 'Antigüedad 12 años', 'A 200 m de la playa', 'Expensas bajas', 'Sin comisión', 'Acepta mascotas', 'Piso 8 de 12', 'Visitas de 10 a 18 hs'],
  pt: ['Rua Augusta 1500', 'Ano 2015', 'Tel. (11) 95555-0142', 'Cód. 884512', 'Disponível em 01/03/2026', 'A 200 m da praia', '2 vagas', 'Aceita pets', '8º andar', 'Condomínio fechado com lazer', 'Aceita financiamento', 'Visitas das 10 às 18h'],
};
/** Portal furniture, slogans and pins that name types, offers and places of their own. */
const DECOYS: Record<'sale' | 'rent', Record<Lang, string[]>> = {
  sale: {
    en: ['Est. payment: {c}/mo', 'Estimated mortgage {c}/mo', 'Est. {c}/mo', 'Great rental yield', 'Currently rented at {c} per month', 'Welcome home!', 'Your dream home awaits', 'Near Lake House Rd', '📍 88 Ocean Ave', 'Down payment as low as {c}'],
    es: ['La casa de tus sueños', 'Tu próxima casa te espera', '📍 Gorriti 4800', '📍 Villa Crespo', 'Zona Villa del Parque', 'Alquilado en {c} por mes', 'Cuotas de {c}', 'Hipoteca {c}/mes', 'Apto profesional'],
    pt: ['A casa dos seus sonhos', 'Sua nova casa te espera', '📍 Rua das Flores, 120', 'Perto de Venda Nova', 'Alugado por {c} por mês', 'Parcelas de {c}'],
  },
  rent: {
    en: ['Welcome home!', 'Your dream home awaits', 'Pet rent: {c}/mo', 'Parking {c} per month', '📍 88 Ocean Ave', 'Near Lake House Rd'],
    es: ['Sentite en casa', 'Tu próxima casa te espera', '📍 Gorriti 4800', '📍 Villa Crespo', 'Zona Villa del Parque', 'Cochera {c} por mes'],
    pt: ['Sua nova casa te espera', '📍 Rua das Flores, 120', 'Perto de Venda Nova', 'Vaga extra {c} por mês'],
  },
};
/** Both ends share what is written once: "{}" is the lower one, "{h}" the upper one. */
const RANGE: Record<'sale' | 'rent', Record<Lang, string[]>> = {
  sale: { en: ['{} - {h}', 'From {} to {h}', 'Price: {} – {h}'], es: ['{} - {h}', 'Desde {} hasta {h}', 'Precio: {} a {h}'], pt: ['{} - {h}', 'De {} a {h}'] },
  rent: { en: ['{} - {h} per month', '{} - {h}/mo', 'Rent: {} to {h} pcm'], es: ['{} - {h} por mes', 'Alquiler de {} a {h} mensuales'], pt: ['{} - {h} por mês', 'Aluguel de {} a {h} mensais'] },
};
type Home = 'apartment' | 'house';

const TITLE: Record<'sale' | 'rent', Record<Lang, string[]>> = {
  sale: { en: ['Apartment for sale in Riverside', 'House for sale', 'Lovely family home for sale'], es: ['Departamento en venta en Palermo', 'Casa en venta', 'Vendo depto', 'Se vende piso reformado', 'Casa en venta en condominio'], pt: ['Apartamento à venda em Pinheiros', 'Casa à venda', 'Vende-se casa em condomínio'] },
  rent: { en: ['Apartment for rent in Riverside', 'Flat to let', 'House for rent'], es: ['Departamento en alquiler en Palermo', 'Alquilo depto', 'Se alquila piso', 'Casa en renta'], pt: ['Apartamento para alugar em Pinheiros', 'Aluguel de casa', 'Alugo apartamento'] },
};

interface Generated {
  text: string;
  market: string;
  price: number;
  currency: string;
  /** Every size the text gives for the home itself; none means the field must stay empty. */
  areas: number[];
  beds: number;
  operation: 'sale' | 'rent';
  type: Home;
}

function generate(seed: number): Generated {
  const r = random(seed);
  const market = r.pick(Object.keys(MARKETS));
  const { langs, sep, currencies, feet } = MARKETS[market]!;
  const lang = r.pick(langs);
  const op = r.pick(['sale', 'rent'] as const);
  // A bare "$" in English text is left open in Argentina and Mexico.
  const currency = r.pick(currencies);
  const group = (n: number) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  const mark = r.pick(currency.marks);
  const money = (n: number, own = mark) => own.replace('{}', () => (n >= 1000 || r.chance(0.5) ? group(n) : String(n)));
  const price = r.int(...currency[op]) * 1000 + r.pick([0, 0, 500, 900, 250]);
  const priceMoney = () => {
    const million = price / 1_000_000;
    if (op === 'sale' && price >= 1_000_000 && Number.isInteger(million * 100) && !/,00|M\.N/.test(mark) && r.chance(0.5)) {
      const digits = sep === '.' ? String(million).replace('.', ',') : String(million);
      return mark.replace('{}', () => digits + r.pick(lang === 'es' ? [' millones', 'M', ' MM'] : lang === 'pt' ? [' milhões', ' mi', 'M'] : ['M', ' million', 'MM', ' Mn']));
    }
    if (op === 'sale' && price < 1_000_000 && price % 1000 === 0 && !/,00|M\.N/.test(mark) && r.chance(0.2)) {
      return mark.replace('{}', () => price / 1000 + (lang === 'en' ? 'k' : r.pick(['k', ' mil'])));
    }
    return money(price);
  };
  const other = (share: [number, number]) => Math.max(25, Math.round((price * r.int(...share)) / 1000));

  const lines = [
    r.pick((r.chance(0.12) ? RANGE : PRICE)[op][lang])
      .replace('{h}', () => money(Math.round((price * r.int(105, 160)) / 100)))
      .replace('{o}', () => money(Math.round(price * 1.1)))
      .replace('{w}', () => money(Math.max(30, Math.round((price * 12) / 52))))
      .replace('{}', priceMoney),
  ];
  const charge = r.int(0, 2);
  // Charges are often in the other currency of the market.
  const chargeMark = () => (r.chance(0.7) ? mark : r.pick(currency.marks));
  for (const line of r.shuffle([...CHARGES[lang]]).slice(0, charge)) {
    lines.push(line.replace('{}', () => money(other(op === 'sale' ? [1, 12] : [60, 400]), chargeMark())));
  }
  if (r.chance(0.5)) {
    lines.push(r.pick(DEPOSITS[op][lang]).replace('{}', () => money(other(op === 'sale' ? [20, 300] : [900, 2100]), chargeMark())));
  }

  const unit = feet && lang === 'en' ? r.pick([' sqft', ' sq ft', ' sq.ft']) : r.pick([' m2', ' m²', 'm²', 'm2']);
  const inUnit = (m2: number) => (feet && lang === 'en' ? Math.round(m2 * 10) : m2);
  const size = (n: number) => group(n) + unit;
  const inM2 = (n: number) => (feet && lang === 'en' ? sqftToM2(n) : n);
  const areas: number[] = [];
  const home = inUnit(r.int(35, 320));
  const areaKind = r.int(0, 3);
  if (areaKind > 0) {
    lines.push(r.pick((areaKind === 1 ? PLAIN_AREA : BUILT)[lang]).replace('{}', () => size(home)));
    areas.push(inM2(home));
  }
  if (r.chance(0.45)) lines.push(r.pick(LOT[lang]).replace('{}', () => size(inUnit(r.int(330, 1500)))));
  if (r.chance(0.35)) lines.push(r.pick(OUTSIDE[lang]).replace('{}', () => size(inUnit(r.int(5, 30)))));

  const beds = r.int(1, 6);
  lines.push(r.pick(BEDS[lang]).replace('{}', String(beds)));
  if (r.chance(0.7)) lines.push(r.pick(BATHS[lang]).replace('{}', String(r.int(1, 5))));
  lines.push(...r.shuffle([...NOISE[lang]]).slice(0, r.int(0, 4)));

  const decoys = r.shuffle([...DECOYS[op][lang]]).slice(0, r.int(0, 2));
  lines.push(...decoys.map((d) => d.replace('{c}', () => money(other(op === 'sale' ? [2, 9] : [30, 200]), chargeMark()))));

  const layout = r.int(0, 4);
  const body = r.shuffle(lines);
  let text = '';
  body.forEach((line, i) => {
    const stop = /[.!?]$/.test(line) ? ' ' : '. ';
    const glue =
      layout === 0 ? '\n' : layout === 1 ? stop : layout === 2 ? r.pick([' | ', ' · ', '; ']) : layout === 3 ? r.pick(['\n', stop, ' | ', '\n\n']) : r.pick([', ', '\n', ', ']);
    // A label on its own line needs its value below it, not a comma list.
    text += (i === 0 ? '' : glue) + (layout === 1 || layout === 4 ? line.replace('\n', ': ') : line);
  });
  const title = r.pick(TITLE[op][lang]);
  if (r.chance(0.9)) text = title + r.pick(['\n', '\n\n', '. ']) + text;
  else text = `${text}\n${title}`;
  const type: Home = /apartment|flat|depto|departamento|piso|apartamento/i.test(title) ? 'apartment' : 'house';
  return { text, market, price, currency: currency.code, areas, beds, operation: op, type };
}

it(`reads ${COUNT} generated listings right, or leaves the field empty`, () => {
  const wrong: string[] = [];
  const filled = { price: 0, area: 0, beds: 0 };
  let withArea = 0;
  for (let seed = 1; seed <= COUNT; seed++) {
    const g = generate(seed);
    const l = parseListingTextRegex(g.text, g.market);
    const bad = (field: string, got: unknown, want: unknown) =>
      wrong.push(`seed ${seed} (${g.market}) ${field}: got ${got}, want ${want}\n${g.text}\n`);
    if (l.priceCents != null) {
      filled.price++;
      if (l.priceCents !== g.price * 100) bad('price', l.priceCents / 100, g.price);
      else if (l.currency != null && l.currency !== g.currency) bad('currency', l.currency, g.currency);
    }
    if (g.areas.length > 0) withArea++;
    if (l.m2 != null) {
      filled.area++;
      if (!g.areas.some((a) => Math.abs(a - l.m2!) < 0.02)) bad('area', l.m2, g.areas[0]);
    }
    if (l.operationType != null && l.operationType !== g.operation) bad('operation', l.operationType, g.operation);
    if (l.propertyType != null && l.propertyType !== g.type) bad('type', l.propertyType, g.type);
    if (l.neighborhood != null && /\d/.test(l.neighborhood)) bad('neighborhood', l.neighborhood, 'no street number');
    if (l.beds != null) {
      filled.beds++;
      if (l.beds !== g.beds) bad('beds', l.beds, g.beds);
    }
  }
  expect(wrong.length, wrong.slice(0, 5).join('\n')).toBe(0);
  // Empty is safe, but a parser that answers nothing helps nobody.
  expect(filled.price / COUNT).toBeGreaterThan(0.9);
  expect(filled.area / withArea).toBeGreaterThan(0.9);
  expect(filled.beds / COUNT).toBeGreaterThan(0.95);
}, 60_000);
