import { describe, expect, it } from 'vitest';
import { FakeLlmClient } from '@reeltor/conversation/llm-client';
import { ArgenpropScraper } from '../../src/scrapers/argenprop-scraper';
import { BayutScraper } from '../../src/scrapers/bayut-scraper';
import { DubizzleScraper } from '../../src/scrapers/dubizzle-scraper';
import { GenericJsonLdScraper } from '../../src/scrapers/generic-jsonld';
import { GrupoOlxScraper } from '../../src/scrapers/grupo-olx-scraper';
import { IdealistaScraper } from '../../src/scrapers/idealista-scraper';
import { ImovelwebScraper } from '../../src/scrapers/imovelweb-scraper';
import { Inmuebles24Scraper } from '../../src/scrapers/inmuebles24-scraper';
import { OlxImoveisScraper } from '../../src/scrapers/olx-imoveis-scraper';
import { parseListingText } from '../../src/scrapers/parse-listing-text';
import { readPortalPrice } from '../../src/scrapers/pasted-amounts';
import { ProperatiScraper } from '../../src/scrapers/properati-scraper';
import { PropertyfinderScraper } from '../../src/scrapers/propertyfinder-scraper';
import { RightmoveScraper } from '../../src/scrapers/rightmove-scraper';
import { ZonapropScraper } from '../../src/scrapers/zonaprop-scraper';

/** What every portal has to get right, on the smallest page that shows it. */

const nextData = (pageProps: unknown) =>
  `<script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps } })}</script>`;
const jsonLd = (node: unknown) => `<script type="application/ld+json">${JSON.stringify(node)}</script>`;

const propertyfinder = (price: object) =>
  PropertyfinderScraper.parseHtml(
    nextData({ propertyResult: { property: { title: 'Flat', price, offering_type: 'Residential for Rent' } } }),
  );
const rightmove = (prices: object) =>
  RightmoveScraper.parseHtml(
    `<script>window.PAGE_MODEL = ${JSON.stringify({ data: JSON.stringify([{ propertyData: 1 }, { transactionType: 'LET', prices, address: { displayAddress: 'High St' } }]) })}</script>`,
  );
const dubizzle = (payload: object) =>
  DubizzleScraper.parseHtml(
    nextData({ reduxWrapperActionsGIPP: [{ type: 'listings/detailPropertyRequest/fulfilled', payload }] }),
  );
const bayut = (title: string, labels: Record<string, string>) =>
  BayutScraper.parseHtml(
    `<h1 aria-label="Property header">${title}</h1>` +
      Object.entries(labels).map(([k, v]) => `<span aria-label="${k}">${v}</span>`).join(''),
  );
const grupoOlx = (pricing: object) =>
  GrupoOlxScraper.parseHtml(nextData({ listing: { title: 'Apartamento', pricingInfos: [pricing] } }), 'zapimoveis');
const olx = (ad: object, url: string) =>
  OlxImoveisScraper.parseHtml(nextData({ ad: { subject: 'Apartamento', properties: [], images: [], ...ad } }), url);
const generic = (node: object) => GenericJsonLdScraper.parseHtml(jsonLd({ '@type': 'Apartment', ...node }));
const properati = (title: string, price: string, area = '85 m²') =>
  ProperatiScraper.parseHtml(
    `<meta property="og:title" content="${title}"><b data-test="listing-price">${price}</b><i data-test="floor-area-value">${area}</i>`,
    'https://www.properati.com.ar/detalle/x',
  );
const argenprop = (name: string, price: string) =>
  ArgenpropScraper.parseHtml(`${jsonLd({ '@type': 'Apartment', name })}<p class="titlebar__price">${price}</p>`);
const navent = (title: string, price: string) => `<h1>${title}</h1><div class="price-value">${price}</div>`;

const price = (l: { priceCents?: number; currency?: string; operationType?: string }) => [l.operationType, l.priceCents, l.currency];

describe('rents that are not monthly', () => {
  it.each([
    ['Propertyfinder, yearly', propertyfinder({ value: 95000, currency: 'AED', period: 'yearly' })],
    ['Propertyfinder, no period', propertyfinder({ value: 95000, currency: 'AED' })],
    ['Rightmove, weekly', rightmove({ primaryPrice: '£450 pw' })],
    ['Rightmove, yearly', rightmove({ primaryPrice: '£95,000 pa' })],
    ['Dubizzle, no period', dubizzle({ price: 95000, section_slug: 'property-for-rent' })],
    ['Bayut, yearly', bayut('Flat for Rent', { Currency: 'AED', Price: '95,000', Frequency: 'Yearly' })],
    ['Bayut, no period', bayut('Flat for Rent', { Currency: 'AED', Price: '95,000' })],
    ['Grupo OLX, yearly', grupoOlx({ businessType: 'RENTAL', price: '95000', rentalInfo: { period: 'YEARLY' } })],
    ['OLX, said in the text', olx({ price: 'R$ 95.000', body: 'Aluguel de R$ 95.000 por ano' }, 'https://sp.olx.com.br/apartamento-para-alugar-1')],
    ['Imovelweb, weekly', ImovelwebScraper.parseHtml(navent('Apartamento', 'R$ 900 por semana'), 'https://www.imovelweb.com.br/aluguel-1.html')],
    ['Zonaprop, yearly', ZonapropScraper.parseHtml(navent('Oficina en alquiler', 'USD 9.000 anual'))],
    ['Argenprop, yearly', argenprop('Departamento en alquiler', 'USD 9.000 por año')],
    ['Inmuebles24, weekly', Inmuebles24Scraper.parseHtml(navent('Casa en renta', 'MN 9,000 por semana'))],
    ['Properati, yearly', properati('Oficina en alquiler en Centro', 'USD 9.000 por año')],
    ['Idealista, yearly', IdealistaScraper.parseHtml('<title>Alquiler de piso</title><span class="info-data-price">9.000 €/año</span>')],
    ['JSON-LD, unit code', generic({ name: 'Flat for rent', offers: { priceSpecification: { price: 95000, priceCurrency: 'AED', unitCode: 'ANN' } } })],
    ['JSON-LD, unit text', generic({ name: 'Flat for rent', offers: { priceSpecification: { price: 450, priceCurrency: 'GBP', unitText: 'WEEK' } } })],
  ])('%s: rent without a price', (_name, listing) => {
    expect(price(listing)).toEqual(['rent', undefined, undefined]);
  });

  it.each([
    ['Propertyfinder', propertyfinder({ value: 9500, currency: 'AED', period: 'monthly' }), 950_000, 'AED'],
    ['Rightmove, both periods', rightmove({ primaryPrice: '£450 pw', secondaryPrice: '£1,950 pcm' }), 195_000, 'GBP'],
    ['Dubizzle', dubizzle({ price: 9500, section_slug: 'property-for-rent', payment_frequency: 'monthly' }), 950_000, 'AED'],
    ['Bayut', bayut('Flat for Rent', { Currency: 'AED', Price: '9,500', Frequency: 'Monthly' }), 950_000, 'AED'],
    ['Grupo OLX', grupoOlx({ businessType: 'RENTAL', price: '2500', rentalInfo: { period: 'MONTHLY' } }), 250_000, 'BRL'],
    ['Zonaprop', ZonapropScraper.parseHtml(navent('Departamento en alquiler', '$ 650.000')), 65_000_000, 'ARS'],
    [
      'JSON-LD, several periods',
      generic({
        name: 'Flat for rent',
        offers: { priceSpecification: [{ price: 450, priceCurrency: 'GBP', unitCode: 'WEE' }, { price: 1950, priceCurrency: 'GBP', unitCode: 'MON' }] },
      }),
      195_000,
      'GBP',
    ],
  ])('%s: a monthly rent is kept', (_name, listing, cents, currency) => {
    expect(price(listing)).toEqual(['rent', cents, currency]);
  });
});

describe('currencies as the page writes them', () => {
  it.each([
    ['Bayut Egypt', bayut('Flat for Sale', { Currency: 'EGP', Price: '5,000,000' }), 'EGP'],
    ['Bayut Saudi Arabia', bayut('Flat for Sale', { Currency: 'SAR', Price: '900,000' }), 'SAR'],
    ['Zonaprop U$D', ZonapropScraper.parseHtml(navent('Casa en venta', 'U$D 120.000')), 'USD'],
    ['Zonaprop US$', ZonapropScraper.parseHtml(navent('Casa en venta', 'US$ 120.000')), 'USD'],
    ['Argenprop U$D', argenprop('Departamento en venta', 'U$D 120.000'), 'USD'],
    ['Inmuebles24 US$', Inmuebles24Scraper.parseHtml(navent('Casa en venta', 'US$ 450,000')), 'USD'],
    ['Inmuebles24 $', Inmuebles24Scraper.parseHtml(navent('Casa en venta', '$ 4,500,000')), 'MXN'],
  ])('%s', (_name, listing, currency) => {
    expect(listing.priceCents).toBeGreaterThan(0);
    expect(listing.currency).toBe(currency);
  });

  it('is empty when structured data has a price and no currency', () => {
    expect(price(generic({ name: 'Flat for sale', offers: { price: 250000 } }))).toEqual(['sale', 25_000_000, undefined]);
  });
});

describe('sizes and rooms', () => {
  it.each([
    ['85 m2', 85],
    [{ value: '85 m2' }, 85],
    ['1,250 sq ft', 116.13],
    [{ value: 1250, unitText: 'ft²' }, 116.13],
    [{ value: 1250, unitText: 'sq. feet' }, 116.13],
    [{ value: 1250, unitCode: 'FTK' }, 116.13],
    [{ value: 3, unitText: 'marla' }, undefined],
  ])('JSON-LD floor size %j is %s m²', (floorSize, m2) => {
    expect(generic({ name: 'Flat', floorSize }).m2).toBe(m2);
  });

  it('JSON-LD total rooms are not bedrooms, and 2.5 baths stay', () => {
    const l = generic({ name: 'Departamento 3 ambientes en venta', numberOfRooms: 3, numberOfBathroomsTotal: 2.5 });
    expect(l.beds).toBeUndefined();
    expect(l.baths).toBe(2.5);
  });

  it('reads grouped and decimal areas whole', () => {
    expect(properati('Casa en venta en Pilar', 'USD 90.000', '1.250 m²').m2).toBe(1250);
    expect(IdealistaScraper.parseHtml('<span>1.250 m² construidos</span>').m2).toBe(1250);
    expect(IdealistaScraper.parseHtml('<span>85,5 m²</span>').m2).toBe(85.5);
  });
});

describe('sale or rent despite a stray word', () => {
  it.each([
    ['Bayut yield', bayut('High Rental Yield | 2BR Apartment for Sale in Marina', { Currency: 'AED', Price: '2,500,000' }), 'sale'],
    ['Imovelweb district', ImovelwebScraper.parseHtml('', 'https://www.imovelweb.com.br/apartamento-para-alugar-em-venda-nova-29.html'), 'rent'],
    ['OLX district', olx({}, 'https://mg.olx.com.br/apartamento-para-alugar-em-venda-nova-29'), 'rent'],
    ['Argenprop sale', argenprop('Departamento en venta apto alquiler temporal', 'USD 90.000'), 'sale'],
    ['Argenprop temporary', argenprop('Departamento en alquiler temporario', 'USD 900'), 'temporary'],
    ['a retreat', generic({ name: 'Lake house', description: 'The perfect vacation retreat. Asking $450,000' }), undefined],
    ['a tenanted flat', generic({ name: 'Flat', description: 'Currently rented, great rental yield. Buy now' }), 'sale'],
  ])('%s', (_name, listing, operation) => {
    expect(listing.operationType).toBe(operation);
  });
});

describe('fees in the text of a page', () => {
  const condo = (text: string) =>
    ImovelwebScraper.parseHtml(`${navent('Casa', 'R$ 890.000')}<p>${text}</p>`, 'https://www.imovelweb.com.br/venda-1.html').fees;
  it.each([
    ['Casa em condomínio com 24h de portaria. Condomínio R$ 650', 'condominio', 65_000],
    ['IPTU 2024 R$ 1.200', 'iptu', 120_000],
  ])('%s', (text, key, amountCents) => {
    expect(condo(text)).toEqual([expect.objectContaining({ key, amountCents, currency: 'BRL' })]);
  });

  it('a number without a currency is no fee', () => {
    expect(condo('Condomínio fechado, 3 quartos')).toBeUndefined();
    expect(Inmuebles24Scraper.parseHtml(`${navent('Casa', 'MN 4,500,000')}<p>Mantenimiento 24 horas, alberca</p>`).fees).toBeUndefined();
  });

  it('mantenimiento is in pesos beside a price in dollars', () => {
    const page = `${navent('Casa en venta', 'USD 450,000')}<p>Mantenimiento $3,500 mensual</p>`;
    const structured = `{"isoCode":"USD","amount":450000,"formattedAmount":"450,000"}`;
    for (const html of [page, `${jsonLd({ '@type': 'House', name: 'Casa en venta' })}${structured}${page}`]) {
      const l = Inmuebles24Scraper.parseHtml(html);
      expect(l.currency).toBe('USD');
      expect(l.fees).toEqual([expect.objectContaining({ amountCents: 350_000, currency: 'MXN' })]);
    }
  });
});

describe('photos of other postings on the page', () => {
  const imgs = (host: string, path: string, ids: number[]) =>
    ids.map((id) => `<img src="https://${host}/avisos/${path}/1200x1200/${id}.jpg">`).join('');
  const ZONA = 'imgar.zonapropcdn.com';
  const url = 'https://www.zonaprop.com.ar/propiedades/clasificado/depto-55512345.html';

  it('Imovelweb keeps only its own', () => {
    const own = imgs('static.imovelwebcdn.com', '1/00/55/51/23/45', [1, 2]);
    const other = imgs('static.imovelwebcdn.com', '1/00/77/00/00/01', [7, 8, 9]);
    const { photos } = ImovelwebScraper.parseHtml(own + other, 'https://www.imovelweb.com.br/propriedades/venda-55512345.html');
    expect(photos.map((p) => p.match(/(\d+)\.jpg/)![1])).toEqual(['1', '2']);
  });

  it('takes none when the posting itself has no photos', () => {
    expect(ZonapropScraper.parseHtml(`"postingId":"55512345"${imgs(ZONA, '1/00/55/00/00/01', [9])}`).photos).toEqual([]);
  });

  it('goes by the address of the page, not the first posting id in it', () => {
    const html = `"postingId":"55000001"${imgs(ZONA, '1/00/55/00/00/01', [9])}${imgs(ZONA, '1/00/55/51/23/45', [1])}`;
    for (const page of [ZonapropScraper.parseHtml(html, url), ZonapropScraper.parseHtml(`<link rel="canonical" href="${url}">${html}`)]) {
      expect(page.photos).toEqual([`https://${ZONA}/avisos/1/00/55/51/23/45/1200x1200/1.jpg`]);
    }
  });
});

describe('a model never overrides what the text says', () => {
  const read = async (text: string, market: string, answer: object) => {
    const llm = new FakeLlmClient([JSON.stringify({ title: 'Home', address: 'Home', ...answer })]);
    return (await parseListingText({ text, market, llm })).listing;
  };
  it.each([
    ['a yearly rent', 'Studio for rent in Marina. AED 95,000 per year. 1 bath', 'UAE', { priceCents: 9_500_000, currency: 'AED' }, undefined],
    ['a weekly rent', 'Flat to rent in Leeds. £450 per week. 2 bedrooms', 'UK', { priceCents: 45_000, currency: 'GBP' }, undefined],
    ['missing cents', 'House for sale $450,000. 3 beds', 'US', { priceCents: 450_000, currency: 'USD' }, 45_000_000],
    ['the building charge', 'Depto en venta USD 90.000. Expensas $ 95.000', 'AR', { priceCents: 9_500_000, currency: 'ARS' }, 9_000_000],
  ])('%s', async (_name, text, market, answer, cents) => {
    expect((await read(text, market, answer)).priceCents).toBe(cents);
  });

  it('keeps the area of the text and its half bath', async () => {
    const l = await read('House for sale $450,000. 1,800 sq ft', 'US', { m2: 1800, baths: 2.5 });
    expect(l).toMatchObject({ m2: 167.23, baths: 2.5 });
  });
});

describe('prices grouped with spaces', () => {
  it.each([
    ['1 250 €', 1_250],
    ['1\u00a0250 €', 1_250],
    ['1\u202f250 €', 1_250],
    ['€ 1 250', 1_250],
    ['25 000', 25_000],
    ['350 000', 350_000],
    ['250 000 €', 250_000],
    ['1 250 000,50 €', 1_250_000.5],
  ])('reads "%s"', (price, value) => {
    expect(readPortalPrice(price).priceCents).toBe(value * 100);
    const l = GenericJsonLdScraper.parseHtml(jsonLd({ '@type': 'Apartment', name: 'Flat', offers: { price, priceCurrency: 'EUR' } }));
    expect(l.priceCents).toBe(value * 100);
  });
});

describe('charges included in the rent', () => {
  const page = (text: string) => `<h1>Depto</h1><div class="price-value">$ 650.000</div><p>${text}</p>`;
  it.each([
    ['Alquiler expensas incluidas $650.000 por mes', undefined],
    ['Alquiler expensas incluidas $600.000 por mes', undefined],
    ['Expensas $ 95.000', 9_500_000],
  ])('Zonaprop: %s', (text, cents) => {
    expect(ZonapropScraper.parseHtml(page(text)).expensasCents).toBe(cents);
  });
  it('Inmuebles24: "mantenimiento incluido" is no fee', () => {
    const l = Inmuebles24Scraper.parseHtml('<h1>Depa</h1><p>Renta con mantenimiento incluido $24,000</p>');
    expect(l).toMatchObject({ fees: undefined, expensasCents: undefined });
  });
});
