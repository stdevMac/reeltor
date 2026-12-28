import { describe, expect, it } from 'vitest';
import type { ScrapedListing } from '../src/scrapers/types';
import { findStreet, withoutStreet } from '../src/scrapers/pasted-address';
import { parseListingText, parseListingTextRegex } from '../src/scrapers/parse-listing-text';

const ad = (line: string) => `Casa en venta en Palermo\n${line}\nUSD 320.000\n3 dormitorios, 2 baños, 140 m2`;

describe('a street line without a label', () => {
  it.each([
    'Thames 1500',
    'THAMES 1500',
    'Thames 1500, CABA',
    'Thames 1500 PB',
    'Av. Santa Fe al 3500',
    'Juncal al 2300',
    'Thames al 1500, Palermo Soho, Capital Federal',
    'Flat 4, 12 Cromwell Road, SW7',
    'Unit 5, 1420 Elm St, Austin',
    'San Martín 640 2º "A"',
    'Gral. Lavalleja 450',
    'José Hernández 2045',
    '25 de Mayo 340',
    'Insurgentes Sur 1457',
    'Av. 9 de Julio 1200',
    'Av. Corrientes 1500, piso 3',
    'Av. Santa Fe 3.450 5º B, Palermo',
    'av corrientes 1500',
    'Av. Santa Fe y Callao',
    'Calle Thames esquina Honduras',
    'Calle 12 entre 45 y 46',
    'Calle 12 n° 450',
    'Ruta 8 km 50, Pilar',
    'C/ Mayor 45, 3º B',
    'Calle de Alcalá, 200, Madrid',
    'Paseo de la Reforma 222, Col. Juárez, CDMX',
    'Rua Augusta, 1500',
    'R. Oscar Freire, 379, Jardins',
    'Praça da Sé 100',
    '12 Oak St',
    '1420 N. Elm Street Apt 4B, Boston, MA',
    '350 5th Ave, New York, NY 10118',
    '221B Baker Street, London NW1 6XE',
    '5 Park Lane',
  ])('%s', (line) => {
    expect(parseListingTextRegex(ad(line), 'AR').address).toBe(line);
  });

  it.each([
    ['*Thames 1500*', 'Thames 1500'],
    ['12 oak st, austin', '12 oak st'],
    ['Venta: Thames 1500', 'Thames 1500'],
    ['Casa en venta - Thames 1500 - USD 320.000', 'Thames 1500'],
    ['FOR SALE: 88 Harbor Dr. Unit 4, Boston, MA', '88 Harbor Dr. Unit 4, Boston, MA'],
    ['10 Downing St, 3 beds, $500,000', '10 Downing St'],
    ['Rua Augusta, 1500 - apto 45 - Consolação', 'Rua Augusta, 1500, apto 45'],
    ['1420 Elm St | Apt 5 | Austin', '1420 Elm St, Apt 5'],
    ['Casa en venta 📍 Gral. Lavalleja 450, Rosario 🛏 3 dormitorios 💰 USD 120.000', 'Gral. Lavalleja 450, Rosario'],
  ])('%s', (line, address) => {
    expect(findStreet([line])).toBe(address);
  });

  it.each([
    'Precio 320000', 'Expensas 8500', 'Entrega Mayo 2026', 'A estrenar 2025', 'Renovado 2020', 'Código 1500',
    'Torre 1200', 'Superficie 1250', 'Tel 4555 1234', 'Lote 450', 'Palermo 1425', 'Austin 78704', 'Escuela 1500',
    'Apto 1204', '3 dormitorios, 2 baños', 'USD 320.000', 'R. 2.500', 'Ideal Inversor 2026',
    'Calle tranquila a 200 m del parque', 'Avenida a 2 cuadras', 'Av. Santa Fe 3500 m²', 'Calle 50 mil pesos',
    'Privada con vigilancia 24 horas', 'Paseo de compras a 300 m', '10 minute drive', '5 min walk to Main St',
    '200 m to Oak Street', '2 car garage', '4 Bedroom Terrace', '3 Storey Terrace', '2 private gardens',
    'PLAZA DE GARAJE 1', 'Plaza de Garaje 15.000 €', 'Plaza de Garaje, 1 trastero', 'PLAZA COMERCIAL A 5 MINUTOS',
    'Av. Juárez 5 minutos', 'AV. JUÁREZ A 10 MINUTOS', 'Plaza Dorada 10 min', 'Carretera Atlixco 15 kms',
    'PRIVADA CON VIGILANCIA 24 HORAS', 'Privada Con Vigilancia 24 hrs', 'CERRADA DE 12 CASAS', 'Frente 1500',
    'Lote Interno 1200', 'Orientación Norte 4500', 'Quincena 1500', 'Mes 2800', 'Plan Procrear 2024',
    'Crédito Infonavit 2500', 'Bono Navideño 5000', 'Rua Pamplona 3 quartos, 2 vagas', 'Rua Pamplona, 3 dormitórios, 2 vagas',
    'Rua Pamplona, 2 vagas', 'Rua Haddock Lobo, 80m2, 2 dorms', 'Rua Pamplona 80m²', 'Rua Tranquila e Segura',
    'Praça Privativa e Playground', 'Praça de Convivência e Playground', 'Residencial Jardins 2000', 'Lançamento Cyrela 2027',
    'Obra Pronta 2025', 'Metrô Brooklin 800', 'Edifício Copacabana 1200', 'Rua Tito, 10 minutos do metrô Vila Romana',
    'Av. Atlântica 1 por andar, 4 suítes', 'Avenida Paulista 24 horas', '1 Basketball Court', '4 Tennis Courts',
    '1 Rooftop Terrace', '2 Communal Gardens', '1 South Facing Terrace', '1 Parking Marina Square',
    '1 new terrace', '24 hour security', 'Con terraza y parrilla 40 m2',
  ])('not in "%s"', (line) => {
    expect(findStreet(['Casa', line], { place: 'Palermo' })).toBeUndefined();
  });

  it.each([
    ['Casa en venta', 'Inmobiliaria Pérez', 'Av. Cabildo 2000'],
    ['Visit us', '500 Main St'],
    ['Depto en Palermo USD 185.000', 'Perez Propiedades', 'Mat. 1234', 'Av. Cabildo 1500', 'Tel. 4781-0000'],
    ['Depto 3 ambientes en Palermo', 'USD 199.000', 'Toribio Achával', 'Av. Cabildo 1500, CABA', 'Tel 4555-1234'],
    ['Depto en Palermo', 'USD 199.000', 'RE/MAX Premium', 'Cramer 1850'],
    ['Depto en Palermo', 'USD 199.000', 'Century 21 Smith', 'Migueletes 1250, Belgrano'],
    ['Casa Monterrey $3,650,000', 'Informes: Lic. María López', 'Av. Constitución 1500, Local 4'],
    ['Gorgeous home', '$550,000', 'Mike Johnson', 'Berkshire Hathaway HomeServices', '1450 W Lake Street, Chicago', '(312) 555-0199'],
    ['Stunning 2 bed flat', '£525,000', 'Knight Frank', '55 Baker Street, London W1U 8AN'],
    ['Lindo apartamento em Moema', 'R$ 900.000', 'Imobiliária Moema', 'Creci 12345', 'Maria', 'Av. Ibirapuera, 2907'],
    ['Casa', 'Century 21 Realty', 'Jane Doe', '512-555-0100', '4301 Westbank Dr, Austin'],
  ])('is not the office of the agency: %s', (...ad) => {
    expect(findStreet(ad)).toBeUndefined();
  });

  it.each([
    ['Venta depto Palermo USD 185.000', 'Cerca de:', '- Av. Cabildo y Juramento', '- Subte D'],
    ['Depto en Palermo', 'Medios de transporte:', 'Línea D', 'Av. Santa Fe y Bulnes'],
  ])('is not a corner nearby: %s', (...ad) => {
    expect(findStreet(ad)).toBeUndefined();
  });

  it('is found above the signature', () => {
    expect(findStreet(['Depto en venta', 'Thames 1500', 'USD 100.000', 'RE/MAX Premium', 'Cramer 1850'])).toBe('Thames 1500');
  });

  it('gives way to a labelled address, and beats a location without a door', () => {
    expect(parseListingTextRegex(ad('Dirección: Gorriti 4800\nThames 1500')).address).toBe('Gorriti 4800');
    expect(parseListingTextRegex(ad('Ubicación: Palermo\nThames 1500')).address).toBe('Thames 1500');
    expect(parseListingTextRegex(ad('📍 Palermo\nThames 1500')).address).toBe('Thames 1500');
  });

  it('is not a distance in a location', () => {
    const us = parseListingTextRegex('Lovely condo\n1420 Elm Street\n$450,000\nLocation: 5 minutes from downtown Austin', 'US');
    expect(us.address).toBe('1420 Elm Street');
    expect(us.descriptionLong).toBe('Lovely condo\n$450,000\nLocation: 5 minutes from downtown Austin');
    expect(parseListingTextRegex('Beach condo\n📍 5 minutes from the beach', 'US')).toMatchObject({
      address: 'Beach condo',
      descriptionLong: 'Beach condo\n📍 5 minutes from the beach',
    });
  });

  it('is fast on long lines', () => {
    const started = performance.now();
    for (const unit of ['Aa ', 'Av. Aa ', '12 oak ', 'Calle A y ', 'A, ', ' ', '1 ', 'A', 'a', '9', 'e/ ', 'en Aa 1500 ', 'de La '])
      for (const start of ['', 'Av. A', '12 ']) findStreet([start + unit.repeat(6000) + '!', (start + unit.repeat(40)).slice(0, 158)]);
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('is fast in taking it out of long lines', () => {
    const started = performance.now();
    for (const unit of ['Aa ', ' ', ', ', 'A', '9', 'y Aa ', 'piso 3 ', '- ', 'entre Aa '])
      for (const start of ['', 'Av. Aa 1500 ']) withoutStreet(start + unit.repeat(6000), 'Av. Aa 1500, piso 3');
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

describe('found in a second round of real ads', () => {
  it.each([
    ['AR', 'Av. Nuevo León 120, Condesa'], ['ES', 'Calle Nueva 14, 2º A'], ['ES', 'Calle Hospital 60'], ['MX', 'Av. Colegio Militar 45'],
    ['AR', 'Av. Parque Roca 3400'], ['AR', 'Juan Domingo Perón 1450'], ['AR', 'Thames 1500 entre Gorriti y Cabrera'],
    ['AR', 'Thames 1500 e/ Gorriti y Cabrera'], ['AR', 'Calle 13 e/ 45 y 46'], ['ES', 'Gran Vía 32'], ['ES', 'Ronda de Segovia 40'],
    ['ES', 'Pza. de España 4'], ['MX', 'Av. Coyoacán 1435, Depto 302, Col. Del Valle'], ['MX', 'Beruti 3300 Piso 4 Depto A'],
    ['US', '742 Bedford Ave, Brooklyn, NY 11205'], ['UK', '22 Bedford Road, London SW4 7HJ'], ['UK', '6 New Road, Ware SG12 7BS'],
    ['US', '118 Front Street, NY'], ['US', '8 Wright Way, Bear, DE 19701'], ['US', '18 Broadway, New York, NY'],
    ['US', '1901 Avenue J, Brooklyn, NY 11230'], ['UK', '19 The Avenue, Richmond TW9 2AL'], ['UK', '46 Church Hill, London E17 9RX'],
    ['BR', 'Rua 15 de Novembro, 600'], ['BR', 'Rua XV de Novembro, 210, Centro'], ['BR', 'Av. Sete de Setembro, 2775'],
    ['BR', 'Rua 3100, 180'], ['BR', 'Rua T-55, 930, Setor Bueno'], ['BR', 'Largo do Arouche, 96, apto 41'], ['BR', 'Rua São Clemente, 185 casa 7'],
  ])('%s %s', (market, line) => {
    expect(parseListingTextRegex(ad(line), market).address).toBe(line);
  });

  it.each<[string, string, string, string]>([
    ['ES', 'Piso en venta en Calle de Alcalá, 200, Salamanca, Madrid', 'Calle de Alcalá, 200, Salamanca, Madrid', 'Piso en venta'],
    ['AR', 'Venta departamento 3 ambientes Av. Rivadavia 5420', 'Av. Rivadavia 5420', 'Venta departamento 3 ambientes'],
    ['AR', 'Hermoso 2 ambientes en Guise 1850', 'Guise 1850', ''],
    ['BR', 'Casa à venda na Rua Coronel Quirino, 1200, Cambuí, Campinas', 'Rua Coronel Quirino, 1200, Cambuí, Campinas', 'Casa à venda'],
    ['BR', 'Apartamento Rua Augusta 1500', 'Rua Augusta 1500', 'Apartamento'],
    ['US', "You'll love this updated townhome at 58 Juniper Ct in Boulder.", '58 Juniper Ct', "You'll love this updated townhome in Boulder."],
    ['US', 'Beach rental home, 905 Mission Blvd, San Diego. $3,800/mo', '905 Mission Blvd, San Diego', 'Beach rental home. $3,800/mo'],
    ['AR', 'Thames 1500 - Depto 3 ambientes con balcón', 'Thames 1500', 'Depto 3 ambientes con balcón'],
    ['AR', 'Thames 1500 - Casa en venta con jardín', 'Thames 1500', 'Casa en venta con jardín'],
    ['BR', 'Rua Augusta, 1500 - Apto 2 dorms, 1 vaga', 'Rua Augusta, 1500', 'Apto 2 dorms, 1 vaga'],
  ])('%s heading "%s"', (market, line, address, title) => {
    const l = parseListingTextRegex(`${line}\n4 habitaciones`, market);
    expect([l.address, l.title ?? '']).toEqual([address, title]);
    expect(l.descriptionLong).not.toContain(address.split(',')[0]);
  });

  it.each<[string, string[]]>([
    ['AR', ['Expensas 85000 | ABL 4500']], ['AR', ['AySA 9800']], ['AR', ['Agua 8500']], ['ES', ['Parcela 350']], ['ES', ['Útiles 280']],
    ['MX', ['Modelo Encino 120']], ['MX', ['Cisterna Rotoplas 5000']], ['MX', ['Tinaco Rotoplas 1100']], ['AR', ['Split Samsung 3000']],
    ['AR', ['Carnaval 1200', 'Semana Santa 800', 'Pascuas 700']], ['AR', ['A 2 cuadras de Av. Santa Fe 3200']],
    ['BR', ['Rua Pamplona, 10º andar, 2 vagas']], ['BR', ['Rua Pamplona, 2 qtos, 1 vaga']], ['BR', ['Rua Pamplona, 2 garagens']],
    ['BR', ['Rua das Flores, 12 x 30 m']], ['BR', ['Rua das Flores, 10x25']], ['BR', ['Av. Brasil, 12 salas comerciais']],
    ['BR', ['Visite o decorado', 'Av. Ibirapuera, 3103']], ['BR', ['Próximo a:', 'Av. Ibirapuera, 3103']],
    ['US', ['1 wraparound terrace']], ['UK', ['2 beautiful gardens']], ['UK', ['1 decked terrace']], ['US', ['12 homes left at Oak Grove']],
    ['UK', ['1930s semi near Station Road']], ['US', ['2026 build near Main Street']], ['UK', ['3 bus routes along Holloway Road']],
    ['US', ['Sales gallery', '55 West 17th St, New York']], ['UK', ['Marketing suite open daily', '55 Bridge Street, Reading']],
    ['US', ['$450,000', 'Sarah Jones', 'Redfin', '1200 Main St, Austin']], ['US', ['5 minutes from Main Street']],
  ])('%s none in %s', (market, lines) => {
    const text = ['Nice home for you', ...lines].join('\n');
    expect(parseListingTextRegex(text, market)).toMatchObject({ address: 'Nice home for you', descriptionLong: text });
  });

  it.each([
    [['FOR SALE', 'Charming Craftsman Bungalow', '1420 Elm Street, Austin', '$450,000'], '1420 Elm Street, Austin'],
    [['Upper West Side one bedroom', 'NO BROKER FEE', '215 W 78th St, New York, NY 10024'], '215 W 78th St, New York, NY 10024'],
    [['Knight Frank are delighted to offer this home', '37 Rectory Grove, London SW4 0DX'], '37 Rectory Grove, London SW4 0DX'],
    [['1420 Elm Street, newly remodeled, hardwood floors', '$450,000'], '1420 Elm Street'],
    [['Home for sale', 'Welcome to 1420 Elm St! 3 beds, 2 baths.'], '1420 Elm St'],
  ])('%s', (lines, address) => {
    expect(findStreet(lines)).toBe(address);
  });

  it.each<[string, string, string]>([
    ['Depto 3 amb Belgrano\nDepto sobre Cabildo 2350, luminoso', 'Av. Cabildo 2350', 'Depto 3 amb Belgrano\nDepto, luminoso'],
    ['Precioso piso en Serrano 45, con portero', 'Calle Serrano 45, 3º izq.', 'Precioso piso, con portero'],
    ['Piso exterior\nC/ Goya 15 - 3º Izquierda', 'C/ Goya 15, 3º Izquierda', 'Piso exterior'],
    ['Laprida 1750, 3° piso por ascensor, muy luminoso', 'Laprida 1750', '3° piso por ascensor, muy luminoso'],
    ['Welcome home to 1812 Maple Ridge', '1812 Maple Ridge Dr, Plano TX', 'Welcome home'],
    ['14 Mill Pond is a rare find.', '14 Mill Pond Ln', 'is a rare find.'],
    ['1420 Elm St. Unit has 2 beds and a balcony.', '1420 Elm Street, Austin', 'Unit has 2 beds and a balcony.'],
    ['12 Cromwell Road. Flat with private garden.', '12 Cromwell Road', 'Flat with private garden.'],
    ['1420 Elm St offers three bedrooms and a pool.', '1420 Elm St', 'offers three bedrooms and a pool.'],
    ['Condo for sale\n88 Ocean Blvd Unit 1204, Long Beach, CA', '88 Ocean Blvd Unit 1204, Long Beach, CA', 'Condo for sale'],
    ['Casa à venda\nEndereço: Rua XV de Novembro, 210, Centro', 'Rua XV de Novembro, 210, Centro', 'Casa à venda'],
    ['Address: 742 Evergreen Way, Austin, TX\n742 Evergreen Way is a rare find', '742 Evergreen Way, Austin, TX', 'is a rare find'],
    ['Linda casa na Rua Augusta, 1500, perto do metrô.', 'Rua Augusta, nº 1500, Consolação', 'Linda casa, perto do metrô.'],
    ['Depto\nDirección: Thames 1500 piso 3 depto B, Palermo', 'Thames 1500 piso 3 depto B, Palermo', 'Depto'],
    ['Rua Augusta, 1500 - Bloco B - Apto 45\nCasa', 'Rua Augusta, 1500, Bloco B, Apto 45', 'Casa'],
    ['Rua Augusta, 1500 - 12º andar - 2 dorms', 'Rua Augusta, 1500', '2 dorms'],
  ])('%s without the street', (text, address, rest) => {
    expect(withoutStreet(text, address)).toBe(rest);
  });

  it('a label with an abbreviation is read whole', () => {
    expect(parseListingTextRegex('Casa à venda\nEndereço: Estr. Francisco da Cruz Nunes, 6501, Itaipu', 'BR').address).toBe(
      'Estr. Francisco da Cruz Nunes, 6501, Itaipu',
    );
  });

  it('a model address of any form is kept out of public text', async () => {
    const llm = { complete: async () => ({ text: JSON.stringify({ title: 'Charming home at 742 Evergreen Way', address: '742 Evergreen Way, Austin', descriptionLong: 'Charming home at 742 Evergreen Way, Austin.' }) }) } as never;
    const { listing } = await parseListingText({ text: 'Charming home\nWelcome to 742 Evergreen Way, Austin!\n$450,000', market: 'US', llm });
    expect(`${listing.title} ${listing.descriptionLong}`).not.toContain('Evergreen');
  });
});

describe('found in a third round of real ads', () => {
  it.each<[string, string, string, string]>([
    ['AR', 'Depto 2 amb\nThames 1240 5to A\nUSD 150.000', 'Thames 1240 5to A', 'Depto 2 amb\nUSD 150.000'],
    ['AR', 'Depto 2 amb\nThames 1240 2do piso\nUSD 150.000', 'Thames 1240 2do piso', 'Depto 2 amb\nUSD 150.000'],
    ['AR', 'Depto 2 amb\nThames 1240 2B\nUSD 150.000', 'Thames 1240 2B', 'Depto 2 amb\nUSD 150.000'],
    ['AR', 'Oficina en alquiler\nLavalle 1290, 7° piso\n$ 450.000', 'Lavalle 1290, 7° piso', 'Oficina en alquiler\n$ 450.000'],
    ['AR', 'Depto 2 amb\nAv. Santa Fe 1240 5to A\nUSD 150.000', 'Av. Santa Fe 1240 5to A', 'Depto 2 amb\nUSD 150.000'],
    ['AR', 'Palermo, Thames 1240\nDepto 2 ambientes\nUSD 150.000', 'Thames 1240', 'Palermo\nDepto 2 ambientes\nUSD 150.000'],
    ['AR', 'Depto 2 amb Thames 1240\nUSD 150.000', 'Thames 1240', 'Depto 2 amb\nUSD 150.000'],
    ['AR', 'Coghlan, Holmberg 2750. Triplex. 180 m2 cub.', 'Holmberg 2750', 'Coghlan. Triplex. 180 m2 cub.'],
    ['ES', 'Oficina en alquiler en Calle Orense 34, Madrid\n1.900 €/mes', 'Calle Orense 34, Madrid', 'Oficina en alquiler\n1.900 €/mes'],
    ['ES', 'Vendo piso en la calle Goya 45 de Madrid\n950.000 €', 'calle Goya 45 de Madrid', 'Vendo piso\n950.000 €'],
    ['AR', 'Depto Caballito\nAv. Rivadavia 5100 y Av. La Plata\nUSD 130.000', 'Av. Rivadavia 5100 y Av. La Plata', 'Depto Caballito\nUSD 130.000'],
    ['ES', 'Local en Tetuán\nCalle Bravo Murillo 24-26\n1.200 €/mes', 'Calle Bravo Murillo 24-26', 'Local en Tetuán\n1.200 €/mes'],
    ['AR', 'Local a la calle\nAv. Corrientes 1450/52\nUSD 190.000', 'Av. Corrientes 1450/52', 'Local a la calle\nUSD 190.000'],
    ['AR', 'Departamento Palermo\nPropiedad 4512\nAv. Thames 1240', 'Av. Thames 1240', 'Departamento Palermo\nPropiedad 4512'],
    ['MX', 'Casa colonial en Mérida\nCalle 60 No. 345 x 35 y 37, Centro\n$6,900,000', 'Calle 60 No. 345 x 35 y 37, Centro', 'Casa colonial en Mérida\n$6,900,000'],
    ['UK', '2 bedroom apartment for sale\nApartment 8, The Maltings, 14 Park Road, Bath BA1 3QW\n£310,000', 'Apartment 8, The Maltings, 14 Park Road, Bath BA1 3QW', '2 bedroom apartment for sale\n£310,000'],
    ['US', '101 Central Park West, Apt 5C, New York, NY 10023\n$4,500,000', '101 Central Park West, Apt 5C, New York, NY 10023', '$4,500,000'],
    ['US', '1420 Elm St, Austin, TX 78704\n3 bed\nSee www.1420elmst.com', '1420 Elm St, Austin, TX 78704', '3 bed\nSee'],
    ['US', 'Lovely home at 1420 Elm St, Austin, TX 78704 with a big yard. $450,000', '1420 Elm St, Austin, TX 78704', 'Lovely home with a big yard. $450,000'],
    ['UK', "Terrace house\n12 St Mary's Road, London W5 5ES\n12 St Marys Road has been extended.", "12 St Mary's Road, London W5 5ES", 'Terrace house\nhas been extended.'],
    ['US', 'Rittenhouse condo\n10 Rittenhouse Sq, Philadelphia, PA 19103\n$3,200,000', '10 Rittenhouse Sq, Philadelphia, PA 19103', 'Rittenhouse condo\n$3,200,000'],
    ['US', 'Sunny colonial for sale\n93 Franklin St\nCome home to 93 Franklin, near the train.', '93 Franklin St', 'Sunny colonial for sale\nCome home, near the train.'],
    ['US', 'Bright rental\n1420 Elm St\nBeautiful apartment at 1420 Elm St with updated kitchen.', '1420 Elm St', 'Bright rental\nBeautiful apartment with updated kitchen.'],
    ['BR', 'Lindo apartamento localizado à Rua Tito, 678, Vila Romana, 3 dormitórios.', 'Rua Tito, 678, Vila Romana', 'Lindo apartamento, 3 dormitórios.'],
    ['BR', 'Casa 3 quartos\nRua das flores, 300 - Centro\nR$ 400.000', 'Rua das flores, 300', 'Casa 3 quartos\nCentro\nR$ 400.000'],
    ['BR', 'Apartamento Copacabana\nRua Tonelero, 180/702, 3 quartos', 'Rua Tonelero, 180/702', 'Apartamento Copacabana\n3 quartos'],
    ['BR', 'Casa à venda na Rua Girassol, n.º 555, Vila Madalena\nR$ 1.700.000', 'Rua Girassol, n.º 555, Vila Madalena', 'Casa à venda\nR$ 1.700.000'],
    ['BR', '*APARTAMENTO À VENDA*\n*Rua Girassol, 555 - Vila Madalena*\n2 vagas', 'Rua Girassol, 555', '*APARTAMENTO À VENDA*\nVila Madalena\n2 vagas'],
    ['BR', 'Casa\n*Endereço:* Rua Girassol, 555\n2 vagas', 'Rua Girassol, 555', 'Casa\n2 vagas'],
    ['BR', 'Loja térrea\nAv. Santo Amaro, 1580 loja 3\nR$ 6.000', 'Av. Santo Amaro, 1580 loja 3', 'Loja térrea\nR$ 6.000'],
    ['BR', 'Apartamento no Jardins\nRua Bela Cintra, 1235, Consolação, São Paulo - SP\nR$ 1.450.000', 'Rua Bela Cintra, 1235, Consolação, São Paulo - SP', 'Apartamento no Jardins\nR$ 1.450.000'],
    ['AR', 'Depto en Palermo\nSoler 4250\nExcelente departamento ubicado en Soler 4250. Cuenta con balcón.', 'Soler 4250', 'Depto en Palermo\nExcelente departamento. Cuenta con balcón.'],
    ['AR', 'Depto en Palermo\nSoler 4250\nMuy luminoso. Ubicado en Soler 4250, a 2 cuadras de Plaza Italia.', 'Soler 4250', 'Depto en Palermo\nMuy luminoso. a 2 cuadras de Plaza Italia.'],
    ['ES', 'Piso en alquiler Barcelona\nCarrer de València 401\n1.700 €/mes', 'Carrer de València 401', 'Piso en alquiler Barcelona\n1.700 €/mes'],
    ['AR', 'Belgrano, 4 amb\nVirrey del Pino 2458\nVirrey del Pino al 2400, entre Cabildo y Ciudad de la Paz.', 'Virrey del Pino 2458', 'Belgrano, 4 amb'],
  ])('%s %s', (market, text, address, rest) => {
    const l = parseListingTextRegex(text, market);
    expect([l.address, l.descriptionLong ?? '']).toEqual([address, rest]);
  });

  it.each<[string, string]>([
    ['ES', 'Piso en Vallecas\n159.900 €\nAnuncio 8842'],
    ['MX', 'Casa en Residencial Los Encinos, entrada por Av. Universidad 2500, Querétaro.'],
    ['AR', 'Depto en Belgrano, 3 ambientes\nVisitas: coordinar en Av. Cabildo 2500'],
    ['AR', 'Casa en Country Los Cardales\nLote 1000 m2, 4 dorm. Expensas $ 420.000. Ruta 9 km 60.'],
    ['US', 'Investment property\n3 Family House On Maple Avenue\n$749,000'],
    ['UAE', 'Office space\n2 Offices Sheikh Zayed Road'],
    ['UK', '3 bed semi in Leeds\n£325,000\nViewings: Hunters, 12 High Street, Leeds LS1 4AB'],
    ['US', 'Great family home\nRecently sold: 1420 Elm St $365,000'],
    ['BR', 'Apartamento 2 dorms\nAo lado do Shopping Eldorado, Av. Rebouças 3970'],
    ['BR', 'Casa 3 quartos\nR$ 400.000\nAgende sua visita! Estamos na Rua Bahia, 300'],
    ['BR', 'Kitnet na Rua Augusta 1500 reais por mês'],
  ])('%s no street in %s', (market, text) => {
    const l = parseListingTextRegex(text, market);
    expect([l.address, l.descriptionLong]).toEqual([text.split('\n')[0], text]);
  });

  it('a model that answers with the heading changes nothing', async () => {
    const text = '2 bed flat in Clapham, available 1 March.';
    const llm = { complete: async () => ({ text: JSON.stringify({ title: '2 bed flat in Clapham', address: '2 bed flat in Clapham', descriptionLong: text }) }) } as never;
    const { listing } = await parseListingText({ text: '2 bed flat in Clapham\n£1,950 pcm', market: 'UK', llm });
    expect([listing.title, listing.descriptionLong]).toEqual(['2 bed flat in Clapham', text]);
  });

  it('reads fees that a portal puts on two lines, unless the amounts come first', () => {
    const fee = (text: string) => parseListingTextRegex(text, 'BR').fees?.map((f) => [f.key, f.amountCents / 100]);
    expect(fee('Apto\nR$ 320.000\nCondomínio\nR$ 640\nIPTU\nR$ 90')).toEqual([['condominio', 640]]);
    expect(fee('Apto\nR$ 3.000\nAluguel\nR$ 640\nCondomínio\nR$ 90\nIPTU')).toBeUndefined();
  });
});

describe('found in a fourth round of real ads', () => {
  it.each<[string, string, string, string]>([
    ['AR', 'Venta departamento en Belgrano. Vidal 2360, 3° B. 3 ambientes, balcón.', 'Vidal 2360, 3° B', 'Venta departamento en Belgrano. 3 ambientes, balcón.'],
    ['MX', 'Departamento en renta en Polanco. Horacio 1510, 2 recámaras.', 'Horacio 1510', 'Departamento en renta en Polanco. 2 recámaras.'],
    ['AR', 'Olazábal 4870, 2 ambientes con balcón\nUSD 132.000', 'Olazábal 4870', '2 ambientes con balcón\nUSD 132.000'],
    ['AR', 'Depto\nThames 1500, luminoso, 65 m2', 'Thames 1500', 'Depto\nluminoso, 65 m2'],
    ['AR', 'Venta departamento 3 ambientes\nVidal 2360 CABA\nUSD 160.000', 'Vidal 2360 CABA', 'Venta departamento 3 ambientes\nUSD 160.000'],
    ['AR', 'Venta departamento\nVidal 2360 Belgrano, CABA', 'Vidal 2360 Belgrano, CABA', 'Venta departamento'],
    ['MX', 'Departamento en Narvarte\nCalle Pitágoras 512, Col. Narvarte Poniente, C.P. 03020, Benito Juárez\n$4,600,000', 'Calle Pitágoras 512, Col. Narvarte Poniente, C.P. 03020, Benito Juárez', 'Departamento en Narvarte\n$4,600,000'],
    ['ES', 'Piso en Madrid\nCalle Goya 25, portal 2, 3º D\n650.000 €', 'Calle Goya 25, portal 2, 3º D', 'Piso en Madrid\n650.000 €'],
    ['US', '1609 Crescent Moon Way\nHenderson, NV 89052\n$689,900', '1609 Crescent Moon Way', 'Henderson, NV 89052\n$689,900'],
    ['UK', 'Three bed\n12 Windmill Hill, Enfield\n£399,950', '12 Windmill Hill, Enfield', 'Three bed\n£399,950'],
    ['UK', 'Two bed flat\n34 Crouch Hill, London N4 4AU\n£450,000', '34 Crouch Hill, London N4 4AU', 'Two bed flat\n£450,000'],
    ['BR', 'Apartamento\nRua Cardoso de Almeida, 1005 - Perdizes, São Paulo - SP, CEP 05013-001', 'Rua Cardoso de Almeida, 1005', 'Apartamento\nPerdizes, São Paulo - SP'],
    ['BR', 'Apartamento\nRua Tuiuti, 2050, Tatuapé, São Paulo - SP, CEP: 03307-005', 'Rua Tuiuti, 2050, Tatuapé, São Paulo - SP, CEP: 03307-005', 'Apartamento'],
    ['BR', 'Icaraí 2 quartos\nRua Gavião Peixoto, 182 / 903', 'Rua Gavião Peixoto, 182 / 903', 'Icaraí 2 quartos'],
    ['US', 'Commercial lot 2.3 acres\n4402 Highway 71 West, Bee Cave, TX 78738', '4402 Highway 71 West, Bee Cave, TX 78738', 'Commercial lot 2.3 acres'],
    ['AR', 'Depto\nUbicado en Av. Scalabrini Ortiz 1520, entre Gorriti y Cabrera. Tiene living comedor.', 'Av. Scalabrini Ortiz 1520, entre Gorriti y Cabrera', 'Depto\nTiene living comedor.'],
    ['ES', 'Piso en venta\nCalle Goya 45, 28001 Madrid\nEl piso está en Calle Goya 45, esquina Velázquez. Dispone de 3 habitaciones.', 'Calle Goya 45, 28001 Madrid', 'Piso en venta\nEl piso está. Dispone de 3 habitaciones.'],
    ['AR', 'Depto Palermo\nThames 2250\nLuminoso, sobre Thames entre Paraguay y Guatemala.', 'Thames 2250', 'Depto Palermo\nLuminoso.'],
    ['AR', 'Thames 1520, Palermo, Luminoso, Balcón, Parrilla. USD 210.000', 'Thames 1520, Palermo', 'Luminoso, Balcón, Parrilla. USD 210.000'],
    ['US', '1420 Elm St, Austin, Pool, Fireplace. $450,000', '1420 Elm St, Austin', 'Pool, Fireplace. $450,000'],
  ])('%s %s', (market, text, address, rest) => {
    const l = parseListingTextRegex(text, market);
    expect([l.address, l.descriptionLong ?? '']).toEqual([address, rest]);
  });

  it.each<[string, string]>([
    ['AR', 'Casa en venta en San Isidro. Superficie 1200. USD 450.000'],
    ['AR', 'Alquiler temporario en Mar del Plata. Enero 1500, febrero 1300, 5 personas'],
    ['ES', 'Casa en Pozuelo de Alarcón. Parcela 1500. Piscina.'],
    ['AR', 'Depto Palermo\nUSD 150.000\nConsultas a Juan Pérez\nOficina: Av. Cabildo 2550'],
    ['AR', 'Venta depto Nuñez. Oficina de ventas: Av. Cabildo 3400. Entrega 2027.'],
    ['AR', 'Depto 2 ambientes en Palermo\nSubte D Bulnes. Cerca de Av. Coronel Díaz 1800.'],
    ['BR', 'Alugo apartamento Rua Bahia 2.200 pacote fechado\n2 quartos, 1 vaga'],
    ['BR', 'Alugo kitnet na Rua Augusta, 1500 com água e luz\n25m²'],
    ['BR', 'Ótimo apartamento\nPerto de tudo:\nColégio São Luís - Rua Luís Coelho, 323'],
    ['US', '3 Level Townhome in Arlington, VA\n$715,000'],
    ['US', '2024 New Construction in Austin, TX\n$715,000'],
    ['UK', '2 Bedroomed Terrace, Leeds LS6 3AA\n£215,000'],
  ])('%s no street in %s', (market, text) => {
    const l = parseListingTextRegex(text, market);
    expect([l.address, l.descriptionLong]).toEqual([text.split('\n')[0], text]);
  });
});

describe('found in a fifth round of real ads', () => {
  it.each<[string, string, string, string]>([
    ['AR', 'Venta piso Libertador 4850\nAv. del Libertador 4850, piso 12\nUSD 980.000', 'Av. del Libertador 4850, piso 12', 'Venta piso\nUSD 980.000'],
    ['ES', 'Piso de lujo en Castellana 180\nPaseo de la Castellana 180, 14º A', 'Paseo de la Castellana 180, 14º A', 'Piso de lujo'],
    ['MX', 'Departamento en Insurgentes 1520\nAv. Insurgentes Sur 1520, Col. Juárez', 'Av. Insurgentes Sur 1520, Col. Juárez', 'Departamento'],
    ['AR', 'Departamento\nAv. Entre Ríos 1450, 7° H\nExcelente ubicación: Av. Entre Ríos 1450, a 2 cuadras del subte.', 'Av. Entre Ríos 1450, 7° H', 'Departamento\nExcelente ubicación: a 2 cuadras del subte.'],
    ['AR', 'Departamento en Flores\nUbicación: Av. Rivadavia 6850, a media cuadra del subte A. Zona muy comercial.', 'Av. Rivadavia 6850', 'Departamento en Flores\na media cuadra del subte A. Zona muy comercial.'],
    ['ES', 'Alquiler en Salamanca\nCalle Lagasca 90, 2º D\nEl piso de la calle Lagasca 90 se entrega sin muebles.', 'Calle Lagasca 90, 2º D', 'Alquiler en Salamanca\nEl piso se entrega sin muebles.'],
    ['AR', 'Depto en Yrigoyen 3245\nHipólito Yrigoyen 3245, 2° 8\nUSD 74.900', 'Hipólito Yrigoyen 3245, 2° 8', 'Depto\nUSD 74.900'],
    ['US', 'Studio at 88 Saint Marks Place - no fee\n88 St Marks Pl, New York, NY 10009', '88 St Marks Pl, New York, NY 10009', 'Studio - no fee'],
    ['US', 'Duplex at 2614 5th Ave\n2614 NW 5th Ave, Miami, FL 33127', '2614 NW 5th Ave, Miami, FL 33127', 'Duplex'],
    ['BR', 'Apartamento 2 quartos na Rua Lopo Gonçalves, 350, Cidade Baixa\nRua Lopo Gonçalves, 350 / 301', 'Rua Lopo Gonçalves, 350 / 301', 'Apartamento 2 quartos, Cidade Baixa'],
    ['BR', 'Apartamento à venda - Rua Barata Ribeiro, 500\nRua Barata Ribeiro, 500/604 - Copacabana', 'Rua Barata Ribeiro, 500', 'Apartamento à venda\nCopacabana'],
    ['BR', 'Casa no Estreito\nRua Aracy Vaz Callado, 710\nO apartamento da Rua Aracy Vaz Callado, 710 tem 3 suítes.', 'Rua Aracy Vaz Callado, 710', 'Casa no Estreito\nO apartamento tem 3 suítes.'],
  ])('%s %s', (market, text, address, rest) => {
    const l = parseListingTextRegex(text, market);
    expect([l.address, l.descriptionLong ?? '']).toEqual([address, rest]);
  });

  it.each<[string, string]>([
    ['UK', 'Two bedroom apartment for sale in Reading\nOffers in excess of £265,000\nHaslams & Co\n159 Friar Street, Reading RG1 1HE'],
    ['US', 'Charming cape in Quincy\n$639,000\nListing courtesy of Harbor Homes, 1250 Hancock Street, Quincy, MA 02169'],
    ['UAE', 'Stunning 2BR | High Floor | Vacant\n360 Degree View\n180 Degree Sea View, close to the beach'],
    ['US', 'Vacant land for sale\nLot 27 Pine Ridge Road, Blue Ridge, GA 30513'],
    ['US', '1925 Tudor in Montclair, NJ\n$1,150,000'],
    ['US', '12 Month Lease in Denver, CO\n$1,150'],
    ['US', 'Move-in ready ranch\n1850 Heated Square Feet\n3 Bedrooms, 2 Baths'],
    ['BR', 'Apartamento 2 quartos em Taubaté\nLocalização: excelente, próximo a escolas, mercados e farmácias'],
    ['BR', 'Apartamento 2 quartos em Taubaté\nEndereço: consultar'],
    ['BR', 'Apartamento no Farol, Maceió\nR$ 450.000\nImobiliária Costa Dourada\nEndereço: Av. Fernandes Lima, 1500, sala 10'],
    ['BR', 'Casa em Londrina\n- Colégio Marista: Rua Maringá, 78\nR$ 580.000'],
    ['BR', 'Casa em Londrina\nNosso endereço: Rua Sergipe, 640, Centro'],
  ])('%s no street in %s', (market, text) => {
    const l = parseListingTextRegex(text, market);
    expect([l.address, l.descriptionLong]).toEqual([text.split('\n')[0], text]);
  });
});

describe('the street stays private', () => {
  it('is left out of the description and the title', () => {
    const l = parseListingTextRegex('12 Oak St, Austin\nBright family home\n$500,000\n3 beds', 'US');
    expect(l).toMatchObject({
      title: 'Bright family home',
      address: '12 Oak St, Austin',
      descriptionLong: 'Bright family home\n$500,000\n3 beds',
    });
    expect(parseListingTextRegex('12 Oak St\n$500,000\n3 beds', 'US').title ?? '').toBe('');
    expect(parseListingTextRegex(ad('Dirección: Thames 1500, CABA')).descriptionLong).not.toContain('Thames');
  });

  it('takes only the street out of a sentence', () => {
    expect(withoutStreet('Hermosa casa ubicada en Thames 1500 con gran jardín\nUSD 1', 'Thames 1500')).toBe(
      'Hermosa casa con gran jardín\nUSD 1',
    );
    expect(withoutStreet('Casa - Thames 1500 - USD 1', 'Thames 1500')).toBe('Casa - USD 1');
  });

  it.each<[string, string, string, string | undefined, string]>([
    // text, market, address, title, description
    ['Dirección: Thames 1500\nDepto 2 dormitorios\nUSD 200.000', 'AR', 'Thames 1500', undefined, 'Depto 2 dormitorios\nUSD 200.000'],
    ['Address: 1420 Elm Street, Austin, TX 78704\nCharming home\n$450,000', 'US', '1420 Elm Street, Austin, TX 78704', 'Charming home', 'Charming home\n$450,000'],
    ['For Sale: 1420 Elm Street\nCharming home\n$450,000', 'US', '1420 Elm Street', 'Charming home', 'For Sale\nCharming home\n$450,000'],
    ['Venta - Thames 1500\nDepto con balcón\nUSD 100.000', 'AR', 'Thames 1500', 'Depto con balcón', 'Venta\nDepto con balcón\nUSD 100.000'],
    ['Thames 1500, Palermo, 2 dormitorios, balcón, USD 100.000', 'AR', 'Thames 1500, Palermo', undefined, '2 dormitorios, balcón, USD 100.000'],
    ['Charming home\n1420 Elm Street, Austin, 3 beds, 2 baths, $450,000', 'US', '1420 Elm Street, Austin', 'Charming home', 'Charming home\n3 beds, 2 baths, $450,000'],
    ['Nice home\n1420 Elm St., Austin\nCome see 1420 ELM STREET today!', 'US', '1420 Elm St., Austin', 'Nice home', 'Nice home\nCome see today!'],
    ['1420 Elm St\nBuilt 1990, 3 bed. 1420 Elm Street is close to everything.', 'US', '1420 Elm St', undefined, 'Built 1990, 3 bed. is close to everything.'],
    ['Charming home\nAddress: 1420 Elm Street, Austin, TX 78704\nWelcome to 1420 Elm Street, a charming three bedroom home.', 'US', '1420 Elm Street, Austin, TX 78704', 'Charming home', 'Charming home\nWelcome, a charming three bedroom home.'],
    ['Depto 3 amb\nThames 1500 7 B\nHermosa unidad en Thames 1500, entre Gorriti y Cabrera', 'AR', 'Thames 1500 7 B', 'Depto 3 amb', 'Depto 3 amb\nHermosa unidad'],
    ['Depto en venta\nAv. Corrientes 1500\nHermoso depto sobre Avenida Corrientes 1500 con balcón', 'AR', 'Av. Corrientes 1500', 'Depto en venta', 'Depto en venta\nHermoso depto con balcón'],
    ['Apartamento à venda\nRua Augusta, 1500, Consolação\nLindo apartamento na Rua Augusta, 1500, perto do metrô e de tudo', 'BR', 'Rua Augusta, 1500, Consolação', 'Apartamento à venda', 'Apartamento à venda\nLindo apartamento, perto do metrô e de tudo'],
    ['Apartamento 2 quartos\nRua Augusta, 1500 - apto 45 - Consolação', 'BR', 'Rua Augusta, 1500, apto 45', 'Apartamento 2 quartos', 'Apartamento 2 quartos\nConsolação'],
    ['Depto en venta\nDirección: Av. Santa Fe y Callao, Recoleta\nUSD 100.000', 'AR', 'Av. Santa Fe y Callao, Recoleta', 'Depto en venta', 'Depto en venta\nUSD 100.000'],
    ['Thames 1500\nDueño vende\nUSD 100.000', 'AR', 'Thames 1500', undefined, 'Dueño vende\nUSD 100.000'],
    ['1420 Elm Street\nAustin, TX\n$450,000', 'US', '1420 Elm Street', undefined, 'Austin, TX\n$450,000'],
  ])('%s', (text, market, address, title, description) => {
    const l = parseListingTextRegex(text, market);
    expect([l.address, l.title || undefined, l.descriptionLong]).toEqual([address, title, description]);
  });

  it('a pinned corner is no neighborhood', () => {
    const l = parseListingTextRegex('📍 Av. Santa Fe y Callao\nDepto 3 ambientes\nUSD 100.000', 'AR');
    expect(l.address).toBe('Av. Santa Fe y Callao');
    expect(l.neighborhood).toBeUndefined();
    expect(`${l.title}${l.descriptionLong}`).not.toContain('Callao');
  });

  it('holds for what a model writes too', async () => {
    const read = async (text: string, market: string, answer: object): Promise<ScrapedListing> =>
      (await parseListingText({ text, market, llm: { complete: async () => ({ text: JSON.stringify(answer) }) } as never })).listing;
    const home = await read('Charming home in Austin\n1420 Elm Street\n$450,000', 'US', {
      title: 'Charming home at 1420 Elm Street',
      address: '1420 Elm Street',
      descriptionLong: 'Charming home in Austin at 1420 Elm Street, close to parks and good schools.',
    });
    expect(home.title).toBe('Charming home');
    expect(home.descriptionLong).toBe('Charming home in Austin, close to parks and good schools.');
    // Only the model found the street.
    const depto = await read('Hermoso depto en Thames 1500, Palermo\nUSD 100.000', 'AR', { title: 'Depto', address: 'Thames 1500, Palermo' });
    expect(depto.descriptionLong).toBe('Hermoso depto, Palermo\nUSD 100.000');
    // No street, nothing to take out.
    const kept = 'Depto 3 ambientes en Palermo, muy luminoso y cerca del subte.';
    const none = await read('Palermo\nDepto 3 ambientes\nUSD 100.000', 'AR', { title: 'Depto', address: 'Palermo', descriptionLong: kept });
    expect(none.descriptionLong).toBe(kept);
  });

  it('keeps a description that has no street', () => {
    const text = 'Casa en venta en Palermo\nUSD 320.000\n3 dormitorios';
    expect(parseListingTextRegex(text).descriptionLong).toBe(text);
  });
});

it('a model that answers with the heading does not hide the street', async () => {
  const llm = (address: string) =>
    ({ complete: async () => ({ text: JSON.stringify({ title: 'Casa', address }) }) }) as never;
  const read = async (address: string) =>
    (await parseListingText({ text: ad('Thames 1500'), market: 'AR', llm: llm(address) })).listing.address;
  expect(await read('Casa en venta en Palermo')).toBe('Thames 1500');
  expect(await read('Thames 1500, Palermo, CABA')).toBe('Thames 1500, Palermo, CABA');
});

it('"wc" counts as baths only when no baths are given', () => {
  expect(parseListingTextRegex('Apto à venda\n3 quartos\n2 wc').baths).toBe(2);
  expect(parseListingTextRegex('Casa en venta\n3 baños\n1 wc').baths).toBe(3);
});

describe('fees next to their name', () => {
  const fees = (line: string, market: string) =>
    (parseListingTextRegex(`Casa en venta\n${line}`, market).fees ?? []).map((f) => [f.key, f.amountCents / 100, f.currency, f.cadence]);
  it.each([
    ['Expensas: $85.000', 'AR', ['expensas', 85000, 'ARS', 'monthly']],
    ['Alquiler $ 500.000 + expensas $ 80.000', 'AR', ['expensas', 80000, 'ARS', 'monthly']],
    ['$ 60.000 de expensas', 'AR', ['expensas', 60000, 'ARS', 'monthly']],
    ['$450,000, $350/mo HOA', 'US', ['hoa', 350, 'USD', 'monthly']],
    ['Property taxes $8,500/yr', 'US', ['property_tax', 8500, 'USD', 'annual']],
    ['Mantenimiento $3,500 mensuales', 'MX', ['mantenimiento', 3500, 'MXN', 'monthly']],
    ['Cond. R$ 850 | IPTU R$ 100/mês', 'BR', ['condominio', 850, 'BRL', 'monthly']],
    ['Gastos de comunidad: 90 €/mes', 'ES', ['comunidad', 90, 'EUR', 'monthly']],
    ['Service charge: AED 22,000 per year', 'UAE', ['service_charge', 22000, 'AED', 'annual']],
    ['Ground rent £250 per annum', 'UK', ['ground_rent', 250, 'GBP', 'annual']],
    ['Service charge £2,000 pa', 'UK', ['service_charge', 2000, 'GBP', 'annual']],
    ['Taxes $3,800 HOA $150', 'US', ['hoa', 150, 'USD', 'monthly']],
    ['Expensas - $ 85.000', 'AR', ['expensas', 85000, 'ARS', 'monthly']],
    ['HOA $250/mo. Built in 1990', 'US', ['hoa', 250, 'USD', 'monthly']],
  ])('%s', (line, market, fee) => expect(fees(line, market)).toEqual([fee]));

  it.each([
    ['USD 900 + expensas', 'AR'],
    ['$ 500.000 expensas incluidas', 'AR'],
    ['Sin expensas $ 500.000', 'AR'],
    ['Expensas $50.000 - $60.000', 'AR'],
    ['HOA $750/quarter', 'US'],
    ...['Annual HOA fee: $600', 'Yearly HOA dues $480', 'Quarterly HOA: $300', 'HOA $300 (quarterly)', 'HOA $300 paid quarterly',
      'HOA $300 every quarter', 'HOA $600 billed annually', 'HOA fee $600, paid annually', 'HOA $350 semi-annually',
      'HOA Fee: $600\nHOA Fee Frequency: Annually'].map((line): [string, string] => [line, 'US']),
    ...['Total alquiler y expensas: $ 850.000', 'Valor final con expensas: $ 850.000', 'Alquiler + expensas = $ 850.000',
      'Alquiler incluye expensas $ 850.000', 'Mes de depósito + mes adelantado + expensas: $ 1.450.000', 'Bajas expensas USD 145.000',
      'Apto crédito - bajas expensas - USD 145.000'].map((line): [string, string] => [line, 'AR']),
    ['HOA $300 every 3 months', 'US'],
    ['Taxes & HOA $1,150/month', 'US'],
    ['Mortgage, taxes, HOA: $2,650', 'US'],
    ['Pool home. No CDD or HOA - $425,000', 'US'],
    ['Community pool, HOA - $325,000', 'US'],
    ['HOA: $500 one-time transfer fee', 'US'],
    ['Service charge: AED 16 yearly per sqft', 'UAE'],
    ['Aluguel, IPTU, condomínio: R$ 3.800', 'BR'],
    ['Aluguel/condomínio R$ 3.800', 'BR'],
    ['Renta y mantenimiento $16,200', 'MX'],
    ['Precio con mantenimiento $16,200', 'MX'],
    ['Comunidad 150 € al trimestre', 'ES'],
    ['Comunidad 180 € (trimestral)', 'ES'],
    ['No HOA $450,000', 'US'],
    ['IPTU R$ 100', 'BR'],
    ['Service charge AED 18 per sqft', 'UAE'],
  ])('none in "%s"', (line, market) => expect(fees(line, market)).toEqual([]));
});
