import { describe, expect, it } from 'vitest';
import {
  findPhoneInText,
  findPhonesInText,
  isOwnNewNumber,
  isSomeoneElsesNumber,
} from './phone-in-text';

type Row = [market: string | null, text: string, phone: string | null];

const PHONES: Row[] = [
  // Argentina
  ['AR', 'Soy Ana, mi cel es 11 5555-1234', '+5491155551234'],
  ['AR', '11 5555 4444', '+5491155554444'],
  ['AR', '1155554444', '+5491155554444'],
  ['AR', '(011) 5555-4444', '+5491155554444'],
  ['AR', '11/5555-4444', '+5491155554444'],
  ['AR', '11-5555-4444', '+5491155554444'],
  ['AR', '11.5555.4444', '+5491155554444'],
  ['AR', '11 15 5555-4444', '+5491155554444'],
  ['AR', '11-15-5555-4444', '+5491155554444'],
  ['AR', '011 15 5555 4444', '+5491155554444'],
  ['AR', '0351 15 555 4444', '+5493515554444'],
  ['AR', '351 555 4444', '+5493515554444'],
  ['AR', '54 9 11 5555 4444', '+5491155554444'],
  ['AR', '+54 11 5555 4444', '+5491155554444'],
  ['AR', '+54-9-11-5555-4444', '+5491155554444'],
  ['AR', '+54 9-11-5555-4444', '+5491155554444'],
  ['AR', '+54.9.11.5555.4444', '+5491155554444'],
  ['AR', '0054 9 11 5555 4444', '+5491155554444'],
  ['AR', '1155551234 15hs', '+5491155551234'],
  ['AR', 'El 27-12-2026 1155551234', '+5491155551234'],
  ['AR', 'El 27/12/2026 a las 15:00, 11 5555 1234', '+5491155551234'],
  ['AR', 'Tengo 250.000.000, mi numero: +54 9 11 5555 1234.', '+5491155551234'],
  ['AR', 'quiero saber el precio 1155554444', '+5491155554444'],
  ['AR', 'Tengo 200000 usd, 11 5555 4444', '+5491155554444'],
  ['AR', '11 5555 4444 usd 200000', '+5491155554444'],
  ['AR', 'busco 3 ambientes 11 5555-4444', '+5491155554444'],
  ['AR', '11 5555-4444 2 ambientes', '+5491155554444'],
  ['AR', 'wsp:1155554444!', '+5491155554444'],
  // Brazil
  ['BR', '11 98765-4321', '+5511987654321'],
  ['BR', '(11) 98765-4321', '+5511987654321'],
  ['BR', '11/98765-4321', '+5511987654321'],
  ['BR', '11987654321', '+5511987654321'],
  ['BR', '011 98765-4321', '+5511987654321'],
  ['BR', '55 11 99999-8888', '+5511999998888'],
  ['BR', '+55 (11) 99999-8888', '+5511999998888'],
  ['BR', '55 3221-4567', '+555532214567'],
  ['BR', '(11) 3456-7890', '+551134567890'],
  ['BR', '(11) 3456-7890 2 quartos', '+551134567890'],
  ['BR', '11 98765-4321 3 quartos', '+5511987654321'],
  ['BR', 'até R$ 500.000, me liga 21 99876-5432', '+5521998765432'],
  ['BR', 'CPF 123.456.789-09, tel 11 98765-4321', '+5511987654321'],
  ['BR', 'CEP 05422-010 cel 11 98765-4321', '+5511987654321'],
  // UAE
  ['UAE', 'call 50 123 4567', '+971501234567'],
  ['UAE', '050 123 4567', '+971501234567'],
  ['UAE', '0501234567', '+971501234567'],
  ['UAE', '050-123-4567', '+971501234567'],
  ['UAE', '971 50 123 4567', '+971501234567'],
  ['UAE', '+971 50 123 4567', '+971501234567'],
  ['UAE', '00971 50 123 4567', '+971501234567'],
  ['UAE', 'office 04 345 6789', '+97143456789'],
  ['UAE', '04 345 6789 2 beds', '+97143456789'],
  ['UAE', 'AED 8000-9000, 050 123 4567', '+971501234567'],
  ['UAE', '055 123 4567 studio 45000 aed', '+971551234567'],
  // US
  ['US', 'call me (305) 555-1234', '+13055551234'],
  ['US', '305 555 1234', '+13055551234'],
  ['US', '305-555-1234', '+13055551234'],
  ['US', '305.555.1234', '+13055551234'],
  ['US', '305/555-1234', '+13055551234'],
  ['US', '3055551234', '+13055551234'],
  ['US', '1 (305) 555-1234', '+13055551234'],
  ['US', '1-305-555-1234', '+13055551234'],
  ['US', '+1 305 555 1234', '+13055551234'],
  ['US', '305\u2013555\u20131234', '+13055551234'],
  ['US', '305\u2011555\u20111234', '+13055551234'],
  ['US', '305\u00a0555\u00a01234', '+13055551234'],
  ['US', 'send me the price 305 555 1234', '+13055551234'],
  ['US', 'I want to visit, my number is 305 555 1234', '+13055551234'],
  ['US', '(305) 555-1234 3 beds', '+13055551234'],
  ['US', '3 beds (305) 555-1234', '+13055551234'],
  ['US', '305 555 1234 $500k', '+13055551234'],
  ['US', 'Budget: $450,000. Text 305-555-1234', '+13055551234'],
  // Mexico
  ['MX', '55 1234 5678', '+525512345678'],
  ['MX', '5512345678', '+525512345678'],
  ['MX', '(55) 1234-5678', '+525512345678'],
  ['MX', '52 55 1234 5678', '+525512345678'],
  ['MX', '+52 55 1234 5678', '+525512345678'],
  ['MX', '+52 1 55 1234 5678', '+525512345678'],
  ['MX', '5215512345678', '+525512345678'],
  ['MX', '81 1234 5678 2 recamaras', '+528112345678'],
  // Spain
  ['ES', 'mi móvil 612.345.678', '+34612345678'],
  ['ES', '612 345 678', '+34612345678'],
  ['ES', '612 34 56 78', '+34612345678'],
  ['ES', 'soy Eva, 612-34-56-78', '+34612345678'],
  ['ES', '612.34.56.78', '+34612345678'],
  ['ES', '+34 612-34-56-78', '+34612345678'],
  ['ES', '34 600 123 456', '+34600123456'],
  ['ES', '912 345 678 2 habitaciones', '+34912345678'],
  ['ES', '612345678', '+34612345678'],
  // United Kingdom
  ['UK', '07911 123456', '+447911123456'],
  ['UK', '07911123456', '+447911123456'],
  ['UK', '7911 123456', '+447911123456'],
  ['UK', '44 7911 123456', '+447911123456'],
  ['UK', '+44 (0)7911 123456', '+447911123456'],
  ['UK', '020 7946 0958', '+442079460958'],
  ['UK', '020 7946 0958 3 bed', '+442079460958'],
  // The next word is not a unit just because it could be one
  ['AR', 'mi cel 1155554444 mil gracias', '+5491155554444'],
  ['AR', 'mi cel 11 5555 4444 mil gracias', '+5491155554444'],
  ['AR', '1155554444 millones de gracias', '+5491155554444'],
  ['BR', '11 98765-4321 mil obrigados', '+5511987654321'],
  ['US', '305-555-1234 am I able to visit?', '+13055551234'],
  ['US', '305 555 1234 am I able to visit?', '+13055551234'],
  ['US', '3055551234, am I able', '+13055551234'],
  ['US', '3055551234\nAm I able', '+13055551234'],
  ['US', '3055551234 k thanks', '+13055551234'],
  ['US', '3055551234. Dollars or euros?', '+13055551234'],
  ['UK', '07911 123 456 pm me', '+447911123456'],
  ['ES', '612 34 56 78 h', '+34612345678'],
  ['AR', '11 5555 4444 120 m2', '+5491155554444'],
  ['UAE', '04 345 6789 1200 sqft', '+97143456789'],
  ['US', '3 pm 305 555 1234 pm me', '+13055551234'],
  ['AR', 'Tengo 200000 dólares 1155554444', '+5491155554444'],
  ['AR', 'Tengo 200000 usd 11 5555 4444', '+5491155554444'],
  ['AR', 'Tengo 200 mil dólares 11 5555 4444', '+5491155554444'],
  // Foreign buyers, and agents without a market
  ['US', '+33 612345678 2 bedrooms', '+33612345678'],
  ['US', '+33 6 12 34 56 78', '+33612345678'],
  ['US', '+57 300 1234567 3 bed', '+573001234567'],
  ['US', '+49 1512 3456789 2 bed', '+4915123456789'],
  ['AR', '+1 305 555 1234', '+13055551234'],
  ['AR', '+598 99 123 456', '+59899123456'],
  ['UAE', '+91 98765 43210', '+919876543210'],
  ['UAE', '+44 7911 123456', '+447911123456'],
  ['ES', '0033 612345678', '+33612345678'],
  ['BR', '+351 912 345 678', '+351912345678'],
  [null, '+54 9 11 5555 4444', '+5491155554444'],
  // Links that are a phone, and phones next to a link or an email
  [null, 'https://wa.me/5491155554444', '+5491155554444'],
  ['US', 'wa.me/+5491155554444?text=Hola%201155551234', '+5491155554444'],
  ['US', 'https://api.whatsapp.com/send?phone=5491155554444&text=hi', '+5491155554444'],
  ['US', 'https://api.whatsapp.com/send/?text=hi&phone=%2B5491155554444', '+5491155554444'],
  ['US', 'tel:+13055551234', '+13055551234'],
  ['US', 'tel:305-555-1234', '+13055551234'],
  ['AR', 'vi https://inmuebles.mercadolibre.com.ar/MLA-1143215678-depto mi cel 11 5555 4444', '+5491155554444'],
  ['US', 'ana@gmail.com 305 555 1234', '+13055551234'],
  ['AR', 'Soy Ana.Mi cel es 1155554444', '+5491155554444'],
];

const NOT_PHONES: Row[] = (
  [
    // Missing area code, or not enough of a number
    ['AR', '5555-4444'],
    ['AR', '15 5555-4444'],
    ['AR', 'mi cel 15 5555 4444'],
    ['US', '555-1234'],
    ['UAE', '41234567'],
    [null, '11 5555 4444'],
    ['AR', 'hola, sigue disponible?'],
    ['AR', '1'],
    // Money
    ['AR', 'Mi presupuesto es 250.000.000 pesos'],
    ['AR', 'Ofrezco 1.150.000.000'],
    ['AR', 'Tengo 1150000000 pesos'],
    ['AR', 'Tengo 1150000000'],
    ['AR', 'USD 1150001500'],
    ['AR', '200000 2500'],
    ['US', 'Budget: $2500000000'],
    ['US', 'my budget is 3055551234'],
    ['US', '$305,555,1234'],
    ['ES', '70000 9000'],
    ['ES', 'hasta 650.000.000'],
    ['BR', 'R$ 11987654321'],
    ['BR', 'orçamento de 1.200.000,00'],
    ['MX', '5500000000'],
    ['UAE', 'budget 25000000'],
    ['US', '3055551234 dollars'],
    ['AR', '1155554444 mil dólares'],
    ['AR', 'ARS 1155554444'],
    ['AR', '1155554444 millones'],
    // From-to ranges
    ['UAE', 'something for 8000-9000 per month'],
    ['UAE', '8000 9000'],
    ['UAE', '8000\u20139000'],
    ['UAE', '2000 - 2500 sqft'],
    ['UAE', '3 beds, 2000 2500 sqft'],
    ['UAE', 'villa 4550 5250 sqft'],
    ['UAE', 'villa 4550-5250 sqft'],
    ['US', 'between 20000-25000'],
    ['AR', 'entre 20.000-25.000'],
    ['AR', '200000-250000'],
    ['UK', '1500 - 2000 2'],
    ['UK', '450000 2027'],
    ['MX', '450000 2027'],
    // Dates and times
    ['AR', 'Podemos ver el 27-12-2026?'],
    ['AR', '27/12/2026 15:00'],
    ['AR', '27.12.2026 1500'],
    ['US', 'Can I visit 2026-12-27 15:00?'],
    ['US', '12/27/2026 3 pm'],
    ['MX', '20 01 2027 10'],
    ['ES', 'del 01-02-2027 al 15-02-2027'],
    // Identity numbers, postcodes, addresses, sizes
    ['BR', 'meu CPF é 123.456.789-09'],
    ['BR', 'cpf 12345678909'],
    ['BR', 'CPF: 11987654321'],
    ['BR', 'CNPJ 12.345.678/0001-95'],
    ['BR', 'Rua Augusta 123 - 05422-010'],
    ['BR', 'CEP 05422010'],
    ['AR', 'DNI 30.123.456'],
    ['AR', 'Av. Santa Fe 1234, piso 5, 1425'],
    ['US', '1200 sq ft, 3 beds, 2 baths, 33101'],
    ['AR', '120 m2 cubiertos 250 m2 totales'],
    // Links and emails
    ['AR', 'https://inmuebles.mercadolibre.com.ar/MLA-1143215678-depto'],
    ['US', 'is it https://www.zillow.com/homedetails/1-Main-St/2134567890_zpid/ ?'],
    ['US', 'www.zillow.com/homedetails/2134567890_zpid/'],
    ['ES', 'idealista.com/inmueble/612345678/'],
    ['ES', 'https://www.idealista.com/inmueble/612345678/'],
    ['UAE', 'https://www.bayut.com/property/details-501234567.html'],
    ['US', 'my email is ana3055551234@gmail.com'],
    ['US', '3055551234@gmail.com'],
    ['US', 'https://t.me/3055551234'],
  ] as Array<[string | null, string]>
).map(([market, text]) => [market, text, null]);

describe('findPhoneInText', () => {
  it('covers enough ground to be worth keeping', () => {
    expect(PHONES.length + NOT_PHONES.length).toBeGreaterThanOrEqual(120);
  });

  it.each(PHONES)('%s: finds the phone in "%s"', (market, text, phone) => {
    expect(findPhoneInText(text, market)).toBe(phone);
  });

  it.each(NOT_PHONES)('%s: sees no phone in "%s"', (market, text) => {
    expect(findPhoneInText(text, market)).toBeNull();
  });

  it('finds each number, with the words around it', () => {
    expect(findPhonesInText('not 305 555 1234, it is 305 555 1235. Thanks', 'US')).toMatchObject([
      { phone: '+13055551234', before: 'not ' },
      { phone: '+13055551235', after: '. Thanks' },
    ]);
  });

  it.each([
    '305 555 1235',
    '305 555 1235 thanks!',
    "sorry, it's 305 555 1235",
    'Sorry, wrong number. 305-555-1235',
    'my number is 305 555 1235, can I visit on Monday?',
    "I can visit on Monday. My cell's not that, my new number is 305 555 1235",
    "my number isn't 305 555 1234, it's 305 555 1235",
    'you can call me at 305 555 1235',
    'perdón, es 305 555 1235',
    'Mi número es 305 555 1235',
    'escribime al 305 555 1235 cuando puedas',
    'desculpa, o número certo é 305 555 1235',
    '305 555 1235 is my number\nCan I visit?',
  ])('reads "%s" as the buyer\u2019s own number', (text) => {
    expect(isOwnNewNumber(findPhonesInText(text, 'US').at(-1)!)).toBe(true);
  });

  it.each([
    "my wife's number is 305 555 1235",
    "sorry, my brother's number is 305 555 1235",
    'call my agent at 305 555 1235',
    'perdón, el número de mi esposa es 305 555 1235',
    'I called 305 555 1235 and nobody answered',
    'is this the right number 305 555 1235?',
    'the office is 305 555 1235',
    'my other number is 305 555 1235',
    '305 555 1235 is my wife',
    'o celular do corretor é 305 555 1235',
  ])('does not take "%s" as the buyer\u2019s own number', (text) => {
    expect(isOwnNewNumber(findPhonesInText(text, 'US').at(-1)!)).toBe(false);
  });

  it.each([
    "my wife's number is 305 555 1235",
    'My brother: his cell... my brother is 305 555 1235',
    'call my agent at 305 555 1235',
    'I called 305 555 1235 and nobody answered',
    '305 555 1235 is my wife',
    'el número de mi esposa es 305 555 1235',
    'el cel de mi hermano: 305 555 1235',
    '305 555 1235 es de mi hermana',
    'o celular do corretor é 305 555 1235',
    'meu número antigo não vale, o telefone da minha irmã é 305 555 1235',
  ])('reads "%s" as another person\u2019s number', (text) => {
    expect(isSomeoneElsesNumber(findPhonesInText(text, 'US').at(-1)!)).toBe(true);
  });

  it.each([
    '305 555 1235',
    'My wife and I want to visit, 305 555 1235',
    'I want to go with my wife 305 555 1235',
    'quiero ir con mi esposa 305 555 1235',
    'soy agente, 305 555 1235',
    'I spoke to my agent, my number is 305 555 1235',
    'llame al 305 555 1235',
    'office 305 555 1235',
    '305 555 1235, my wife wants to see it',
  ])('takes "%s" as a way to reach the buyer', (text) => {
    expect(isSomeoneElsesNumber(findPhonesInText(text, 'US').at(-1)!)).toBe(false);
  });

  it('stays fast on a message made of figures', () => {
    const started = performance.now();
    findPhoneInText('12 '.repeat(700), 'AR');
    findPhoneInText('1 - '.repeat(500), 'AR');
    findPhoneInText('9'.repeat(2000), 'AR');
    findPhoneInText('123 456 789 h '.repeat(140), 'AR');
    findPhoneInText('a'.repeat(2000), 'AR');
    findPhoneInText('a.'.repeat(1000), 'AR');
    findPhoneInText('a-'.repeat(1000), 'AR');
    expect(performance.now() - started).toBeLessThan(1500);
  });
});
