import { expect, it } from 'vitest';
import { parseListingTextRegex } from '../src/scrapers/parse-listing-text';

/**
 * Short ads as agents type them: every fact in any order, often with nothing
 * but a space between them. A value is never wrong, and nearly all are read.
 */
let state = 7;
/** mulberry32: the same ads on every run. */
const random = () => {
  state = (state + 0x6d2b79f5) | 0;
  let t = Math.imul(state ^ (state >>> 15), 1 | state);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(items: T[]) => items[Math.floor(random() * items.length)]!;
const LANGUAGES = [
 { h: ['House for sale','Condo for sale','Home for sale in Tampa'], p: ['$450,000','$ 450,000','USD 450,000'], c: 45000000, bd: ['3 bed','3 beds','3 bedrooms','3 BR','3br'], ba: ['2 bath','2 baths','2 bathrooms','2 full baths','2ba'], pk: ['2 car garage','garage','2 parking spaces'], m: ['1,500 sq ft','1500 sqft','1,500 SF'], v: 139.35, x: ['patio','pool','balcony','fenced yard','new kitchen','storage','HOA $250/month','built 1985','close to schools'] },
 { h: ['Vendo depto','Casa en venta','Departamento en venta en Palermo','Vendo PH'], p: ['USD 98.000','U$S 98.000','USD 98,000'], c: 9800000, bd: ['3 dormitorios','3 dorm','3 dorm.','3 recámaras','3 habitaciones'], ba: ['2 baños','2 banos','2 baños completos'], pk: ['2 cocheras','cochera','garage'], m: ['85 m2','85m²','85 mts2','85 m2 cubiertos'], v: 85, x: ['patio','balcón','pileta','terraza','baulera','dormitorio en suite','expensas $ 50.000','apto crédito','acepta permuta','cocina integrada','parrilla'] },
 { h: ['Apartamento à venda','Apto à venda','Casa à venda em Pinheiros'], p: ['R$ 850.000','R$850.000','R$ 850.000,00'], c: 85000000, bd: ['3 quartos','3 dorms','3 dormitórios'], ba: ['2 banheiros','2 banheiros completos'], pk: ['2 vagas','garagem','2 vagas de garagem'], m: ['82m²','82 m²','82 m2'], v: 82, x: ['varanda gourmet','piscina','sacada','suíte','condomínio R$ 900','IPTU R$ 200','aceita permuta','churrasqueira','sala ampla'] },
];

type Fact = ['priceCents' | 'beds' | 'baths' | 'm2' | 'parkingSpots' | '', string, number | undefined];

it('reads short ads with their facts in any order', () => {
  const wrong: string[] = [];
  let facts = 0;
  let read = 0;
  for (let n = 0; n < 6000; n++) {
    const l = pick(LANGUAGES);
    const all: Fact[] = [
      ['priceCents', pick(l.p), l.c],
      ['beds', pick(l.bd), 3],
      ['baths', pick(l.ba), 2],
      ['m2', pick(l.m), l.v],
    ];
    const parking = pick(l.pk);
    if (random() < 0.6) all.push(['parkingSpots', parking, parking.includes('2') ? 2 : undefined]);
    for (let e = 0; e < 3; e++) {
      const extra = pick(l.x);
      if (!all.some(([, text]) => text === extra)) all.push(['', extra, undefined]);
    }
    for (let i = all.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [all[i], all[j]] = [all[j]!, all[i]!];
    }
    const text = [pick(l.h), ...all.map((f) => f[1])].join(pick([' ', ' ', ', ', '\n', ' - ', ' | ', '. ', ' • ']));
    const got = parseListingTextRegex(text);
    for (const [key, , want] of all) {
      if (!key || want == null) continue;
      facts++;
      const value = got[key];
      if (value == null) continue;
      if (Math.abs(value - want) < 0.5) read++;
      else wrong.push(`${key} ${value} instead of ${want}: ${text}`);
    }
  }
  expect(wrong).toEqual([]);
  expect(read / facts).toBeGreaterThan(0.95);
});
