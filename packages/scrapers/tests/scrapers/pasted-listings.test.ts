import { describe, expect, it } from 'vitest';
import type { ScrapedListing } from '../../src/scrapers/types';
import { parseListingTextRegex } from '../../src/scrapers/parse-listing-text';

type Fields = Partial<
  Pick<
    ScrapedListing,
    | 'address'
    | 'neighborhood'
    | 'currency'
    | 'operationType'
    | 'propertyType'
    | 'beds'
    | 'baths'
    | 'm2'
    | 'parkingSpots'
    | 'amenities'
  >
> & { price?: number };

// Whole listings the way agents paste them, with every field a reader would
// fill in. A field left out must stay empty.
const LISTINGS: Array<[name: string, market: string | null, text: string, fields: Fields]> = [
  [
    'AR portal, dollars and expensas', 'AR',
    `Departamento en venta en Palermo
Ubicación: Av. Corrientes 1500, Buenos Aires
USD 120.000
Expensas: $ 95.000
3 ambientes, 2 dormitorios, 1 baño, 65 m², 1 cochera
Pileta, parrilla y seguridad 24 hs.`,
    { address: 'Av. Corrientes 1500, Buenos Aires', neighborhood: 'Palermo', price: 120000, currency: 'USD', operationType: 'sale', propertyType: 'apartment', beds: 2, baths: 1, m2: 65, parkingSpots: 1, amenities: ['Pool', 'Security', 'BBQ'] },
  ],
  [
    'AR WhatsApp with emojis', 'AR',
    `🏠 ALQUILO DEPTO 2 AMB en Villa Crespo
📍 Dirección: Gral. Lavalleja 450
💰 $ 650.000 + expensas $ 80.000
🛏 1 dormitorio 🚿 1 baño
📐 42 m2 con balcón`,
    { address: 'Gral. Lavalleja 450', neighborhood: 'Villa Crespo', price: 650000, currency: 'ARS', operationType: 'rent', propertyType: 'apartment', beds: 1, baths: 1, m2: 42, amenities: ['Balcony'] },
  ],
  [
    'AR labelled sheet', 'AR',
    `PH en venta
Barrio: Boedo
Precio: U$S 98.500
Dormitorios: 3
Baños: 2
Cocheras: 1
Superficie total: 110 m2
Terraza y parrilla propia`,
    { address: 'Boedo', neighborhood: 'Boedo', price: 98500, currency: 'USD', operationType: 'sale', propertyType: 'ph', beds: 3, baths: 2, m2: 110, parkingSpots: 1, amenities: ['Terrace', 'BBQ'] },
  ],
  [
    'AR expensas first, street named after a country', 'AR',
    `Alquiler departamento México 1200, Monserrat
Exp. $120.000. Alquiler $750.000
2 dormitorios, 1 baño, 58 m²
Requisitos: garantía propietaria y depósito $750.000`,
    { address: 'México 1200', price: 750000, currency: 'ARS', operationType: 'rent', propertyType: 'apartment', beds: 2, baths: 1, m2: 58 },
  ],
  [
    'AR holiday let', 'AR',
    `Alquiler temporario en Mar del Plata
A 2 cuadras del mar. USD 70 por día.
Capacidad 4 personas, 2 dormitorios, 1 baño y medio`,
    { address: 'Alquiler temporario en Mar del Plata', neighborhood: 'Mar del Plata', price: 70, currency: 'USD', operationType: 'temporary', beds: 2, baths: 1 },
  ],
  [
    'AR country house', 'AR',
    `Casa en barrio cerrado con mantenimiento USD 250.000 en venta
Lote 800 m2. 4 dormitorios (1 en suite), 3 baños, 2 cocheras, pileta y jardín.`,
    { address: 'Casa en barrio cerrado con mantenimiento USD 250.000 en venta', price: 250000, currency: 'USD', operationType: 'sale', propertyType: 'house', beds: 4, baths: 3, parkingSpots: 2, amenities: ['Pool', 'Garden'] },
  ],
  [
    'AR in English, bare dollar', 'AR',
    `Lovely flat for rent in Recoleta
$900 per month, bills included
1 bedroom, 1 bathroom, 45 sqm, elevator`,
    { address: 'Lovely flat for rent in Recoleta', neighborhood: 'Recoleta', price: 900, operationType: 'rent', propertyType: 'apartment', beds: 1, baths: 1, m2: 45, amenities: ['Elevator'] },
  ],
  [
    'AR land', 'AR',
    `VENDO TERRENO
Ubicación: Ruta 8 km 50, Pilar
Superficie: 1.250 m²
Valor: USD 45.000`,
    { address: 'Ruta 8 km 50, Pilar', price: 45000, currency: 'USD', operationType: 'sale', propertyType: 'land', m2: 1250 },
  ],
  [
    'MX house with half bath', 'MX',
    `Casa en venta en Zibatá, Querétaro
$4,350,000 MXN
4 recámaras, 3.5 baños, 2 estacionamientos
210 m² de construcción
Mantenimiento: $1,800 mensuales
Alberca, gimnasio y jardín`,
    { address: 'Casa en venta en Zibatá, Querétaro', neighborhood: 'Zibatá', price: 4350000, currency: 'MXN', operationType: 'sale', propertyType: 'house', beds: 4, baths: 3.5, m2: 210, parkingSpots: 2, amenities: ['Pool', 'Gym', 'Garden'] },
  ],
  [
    'MX rent, informal', 'MX',
    `Rento depa en la Roma $18,000 mensuales
2 recámaras 1 baño 70 mts2
Depósito $18,000 y aval`,
    { address: 'Rento depa en la Roma $18,000 mensuales', neighborhood: 'Roma', price: 18000, currency: 'MXN', operationType: 'rent', propertyType: 'apartment', beds: 2, baths: 1, m2: 70 },
  ],
  [
    'MX condominium', 'MX',
    `Casa en venta en condominio $3,500,000
Ubicación: Col. Del Valle, CDMX
3 recámaras | 2 baños | 1 cajón de estacionamiento | 145 m2`,
    { address: 'Col. Del Valle, CDMX', price: 3500000, currency: 'MXN', operationType: 'sale', propertyType: 'house', beds: 3, baths: 2, m2: 145, parkingSpots: 1 },
  ],
  [
    'MX warehouse', 'MX',
    `Se vende bodega industrial
Parque Industrial Toluca
$ 12.5 millones
1,200 m² de nave`,
    { address: 'Se vende bodega industrial', price: 12500000, currency: 'MXN', operationType: 'sale', propertyType: 'warehouse', m2: 1200 },
  ],
  [
    'MX beach flat in dollars', 'MX',
    `Departamento en venta en Playa del Carmen
Desde $185,000 USD. Enganche $37,000 USD
1 recámara, 1 baño, 55 m2, alberca y elevador`,
    { address: 'Departamento en venta en Playa del Carmen', neighborhood: 'Playa del Carmen', price: 185000, currency: 'USD', operationType: 'sale', propertyType: 'apartment', beds: 1, baths: 1, m2: 55, amenities: ['Pool', 'Elevator'] },
  ],
  [
    'MX office', 'MX',
    `Oficina en renta en Polanco
$45,000 + IVA mensuales
120 m2, 2 baños, 3 cajones de estacionamiento`,
    { address: 'Oficina en renta en Polanco', neighborhood: 'Polanco', price: 45000, currency: 'MXN', operationType: 'rent', propertyType: 'office', baths: 2, m2: 120, parkingSpots: 3 },
  ],
  [
    'US MLS style', 'US',
    `FOR SALE: 1420 Elm St, Austin, TX 78704
List price: $725,000
4 beds, 2.5 baths, 2,150 sqft, 2-car garage
Built in 1998. HOA $350/mo. Property tax: $9,400/yr
Pool and grill area`,
    { address: '1420 Elm St, Austin, TX 78704', price: 725000, currency: 'USD', operationType: 'sale', beds: 4, baths: 2.5, m2: 199.74, parkingSpots: 2, amenities: ['Pool', 'BBQ'] },
  ],
  [
    'US rental, HOA words first', 'US',
    `Condo for rent in Brickell
With low HOA of $250/mo, security deposit: $2,900
Rent: $2,900 per month
2BR/2BA, 1,100 sq ft, gym, balcony`,
    { address: 'Condo for rent in Brickell', neighborhood: 'Brickell', price: 2900, currency: 'USD', operationType: 'rent', propertyType: 'apartment', beds: 2, baths: 2, m2: 102.19, amenities: ['Balcony', 'Gym'] },
  ],
  [
    'US in Spanish', 'US',
    `Casa en venta en Houston, Texas
$325,000
3 recámaras, 2 1/2 baños, garaje para 2 autos
1,850 pies cuadrados`,
    { address: 'Casa en venta en Houston, Texas', neighborhood: 'Houston', price: 325000, currency: 'USD', operationType: 'sale', propertyType: 'house', beds: 3, baths: 2.5, m2: 171.87, parkingSpots: 2 },
  ],
  [
    'US labelled sheet', 'US',
    `Address: 88 Harbor Dr. Unit 4, Boston, MA
Price: $899k
Bedrooms: 2
Bathrooms: 1.5
Parking: 1
Property type: Condo
For sale by owner`,
    { address: '88 Harbor Dr. Unit 4, Boston, MA', price: 899000, currency: 'USD', operationType: 'sale', propertyType: 'apartment', beds: 2, baths: 1.5, parkingSpots: 1 },
  ],
  [
    'BR sale with charges', 'BR',
    `Apartamento à venda em Pinheiros
R$ 850.000,00
Condomínio R$ 1.200 | IPTU R$ 300
3 quartos (1 suíte), 2 banheiros, 2 vagas, 98 m²
Piscina, academia e churrasqueira`,
    { address: 'Apartamento à venda em Pinheiros', neighborhood: 'Pinheiros', price: 850000, currency: 'BRL', operationType: 'sale', propertyType: 'apartment', beds: 3, baths: 2, m2: 98, parkingSpots: 2, amenities: ['Pool', 'Gym', 'BBQ'] },
  ],
  [
    'BR rent, charges included', 'BR',
    `Aluguel com condomínio R$ 2.500
Endereço: R. Augusta 1500, Consolação
2 dormitórios, 1 banheiro, 1 vaga, 60m²`,
    { address: 'R. Augusta 1500, Consolação', price: 2500, currency: 'BRL', operationType: 'rent', beds: 2, baths: 1, m2: 60, parkingSpots: 1 },
  ],
  [
    'BR suite named first', 'BR',
    `Casa em condomínio R$ 1.850.000 à venda
Bairro: Alphaville
1 suíte e 3 quartos, 4 banheiros, 250 m² de área construída, terreno 400 m²`,
    { address: 'Alphaville', neighborhood: 'Alphaville', price: 1850000, currency: 'BRL', operationType: 'sale', propertyType: 'house', beds: 3, baths: 4, m2: 250 },
  ],
  [
    'BR season let', 'BR',
    `Aluguel por temporada em Florianópolis
Diária R$ 450
Casa com 3 quartos, 2 banheiros, a 200 m da praia, jardim`,
    { address: 'Aluguel por temporada em Florianópolis', neighborhood: 'Florianópolis', price: 450, currency: 'BRL', operationType: 'temporary', propertyType: 'house', beds: 3, baths: 2, amenities: ['Garden'] },
  ],
  [
    'ES flat with fees', 'ES',
    `Piso en venta en Chamberí, Madrid
325.000 €
3 habitaciones, 2 baños, 95 m²
IBI 400 €. Gastos de comunidad 90 €
Ascensor y terraza`,
    { address: 'Piso en venta en Chamberí, Madrid', neighborhood: 'Chamberí', price: 325000, currency: 'EUR', operationType: 'sale', propertyType: 'apartment', beds: 3, baths: 2, m2: 95, amenities: ['Terrace', 'Elevator'] },
  ],
  [
    'ES rent, deposit first', 'ES',
    `Fianza 2.200 €. Piso en alquiler 1.100 €/mes
Dirección: C/ Mayor 45, 3º B
2 hab. 1 baño. 70 m2`,
    { address: 'C/ Mayor 45, 3º B', price: 1100, currency: 'EUR', operationType: 'rent', propertyType: 'apartment', beds: 2, baths: 1, m2: 70 },
  ],
  [
    'ES shop', 'ES',
    `Local comercial en alquiler
Zona centro. 850 €/mes
80 m², 1 baño`,
    { address: 'Local comercial en alquiler', price: 850, currency: 'EUR', operationType: 'rent', propertyType: 'commercial', baths: 1, m2: 80 },
  ],
  [
    'UAE marina flat', 'UAE',
    `Apartment for sale
Location: Dubai Marina, Dubai
AED 1,850,000
2 bedrooms, 3 bathrooms, 1,250 sq.ft, 1 parking
Service charge: AED 18,000 per year
Pool, gym, 24/7 security`,
    { address: 'Dubai Marina, Dubai', price: 1850000, currency: 'AED', operationType: 'sale', propertyType: 'apartment', beds: 2, baths: 3, m2: 116.13, parkingSpots: 1, amenities: ['Pool', 'Gym', 'Security'] },
  ],
  [
    'UAE villa rent', 'UAE',
    `Villa for rent in Arabian Ranches
250,000 AED yearly
4 beds | 5 baths | 3,500 sqft | garden`,
    { address: 'Villa for rent in Arabian Ranches', neighborhood: 'Arabian Ranches', operationType: 'rent', propertyType: 'house', beds: 4, baths: 5, m2: 325.16, amenities: ['Garden'] },
  ],
  [
    'UK flat to let', 'UK',
    `Flat to let in Clapham
£1,850 pcm. Deposit £2,100. Council tax £140 per month
2 double bedrooms, 1 bathroom, 65 sq m`,
    { address: 'Flat to let in Clapham', neighborhood: 'Clapham', price: 1850, currency: 'GBP', operationType: 'rent', propertyType: 'apartment', beds: 2, baths: 1, m2: 65 },
  ],
  [
    'Canadian house on a US account', 'US',
    `House for sale in Toronto
C$1,450,000
4 bedrooms, 3 bathrooms, 2 garage`,
    { address: 'House for sale in Toronto', neighborhood: 'Toronto', price: 1450000, operationType: 'sale', propertyType: 'house', beds: 4, baths: 3, parkingSpots: 2 },
  ],
  [
    'AR owner sells', 'AR',
    `*DUEÑO VENDE* Casa en Lomas de Zamora
Precio U$S 210.000 (escucho ofertas)
3 dorm, 2 baños completos, quincho y parrilla
Lote 300 m2. Sup. cubierta 180 m2`,
    { address: '*DUEÑO VENDE* Casa en Lomas de Zamora', neighborhood: 'Lomas de Zamora', price: 210000, currency: 'USD', operationType: 'sale', propertyType: 'house', beds: 3, baths: 2, m2: 180, amenities: ['BBQ'] },
  ],
  [
    'MX land priced per square metre first', 'MX',
    `Terreno en venta en Valle de Bravo
Superficie 1,000 m2
Precio por m2: $2,500
Precio total: $2,500,000`,
    { address: 'Terreno en venta en Valle de Bravo', neighborhood: 'Valle de Bravo', price: 2500000, currency: 'MXN', operationType: 'sale', propertyType: 'land', m2: 1000 },
  ],
  [
    'MX presale', 'MX',
    `Preventa! Departamentos en Tulum desde $2,950,000 pesos
2 recs, alberca, gym
Entrega diciembre 2026. Apartado $20,000`,
    { address: 'Preventa! Departamentos en Tulum desde $2,950,000 pesos', price: 2950000, currency: 'MXN', operationType: 'sale', propertyType: 'apartment', beds: 2, amenities: ['Pool', 'Gym'] },
  ],
  [
    'US portal copy with a lot size', 'US',
    `3 Bed | 2 Bath | 1,640 Sq Ft
$515,000
27 Maple Ave, Portland, OR 97201
Built 1956. Lot size: 5,000 sq ft. Open house Sat 12-2.`,
    { address: '27 Maple Ave, Portland, OR 97201', price: 515000, currency: 'USD', beds: 3, baths: 2, m2: 152.36 },
  ],
  [
    'ES penthouse', 'ES',
    `Ático en venta en Gracia, Barcelona
595.000€ (negociable)
2 dormitorios dobles, 2 baños, 88 m2 construidos + 40 m2 de terraza`,
    { address: 'Ático en venta en Gracia, Barcelona', neighborhood: 'Gracia', price: 595000, currency: 'EUR', operationType: 'sale', propertyType: 'apartment', beds: 2, baths: 2, m2: 88, amenities: ['Terrace'] },
  ],
  [
    'UAE broker line', 'UAE',
    `2BR + Maid | Downtown Dubai | Burj views
Asking price: AED 3.2M
1,480 sqft, 3 baths, 1 covered parking, vacant on transfer`,
    { address: '2BR + Maid | Downtown Dubai | Burj views', price: 3200000, currency: 'AED', beds: 2, baths: 3, m2: 137.5, parkingSpots: 1 },
  ],
  [
    'no market, price on request', null,
    `Departamento en venta en Punta del Este
Precio: a consultar
Avda. Gorlero 800, 2 dormitorios, 2 baños, 85 m2, piscina`,
    { address: 'Avda. Gorlero 800', neighborhood: 'Punta del Este', operationType: 'sale', propertyType: 'apartment', beds: 2, baths: 2, m2: 85, amenities: ['Pool'] },
  ],
];

// text | market | price | m² | type, "-" is empty. The built area counts, not the
// lot or a balcony, and a lot is only the type when it is what is for sale.
const HOMES = String.raw`
Beautiful single family home for sale in Orlando, FL. 3 beds 2 baths on a 0.25 acre lot. $415,000|US|415000|-|house
4bd/3ba for sale in Reno. Home office, big yard. $610,000|US|610000|-|-
Charming home for sale on a corner lot in Tampa. $389,000|US|389000|-|house
4 Bedroom Ranch for sale\nlarge lot, home office\n$520,000|US|520000|-|-
Parcela: 500 m²\nConstruidos: 210 m²\nChalet en venta 450.000 €|ES|450000|210|house
Casa en venta 180 m2 de terreno, 240 m2 de construcción. $4,200,000|MX|4200000|240|house
Casa à venda 360 m² de terreno, 210 m² construídos R$ 890.000|BR|890000|210|house
House for sale 7,200 sq ft lot, 1,850 sq ft living area $700,000|US|700000|171.87|house
Villa for sale Plot area 4,500 sq.ft. | Built-up 3,200 sq.ft. AED 5,100,000|UAE|5100000|297.29|house
Depto en venta. Balcón de 12 m2, 85 m2 cubiertos. USD 140.000|AR|140000|85|apartment
OPORTUNIDAD!! Depto 2 amb Almagro\nUSD 89.900 (escucha oferta)\nExp: $85.000\n42m2 tot / 38m2 cub|AR|89900|38|apartment
Dueño vende PH 3 amb con terraza propia de 40 m2\nU$S 115.000\nSin expensas\n68 m2|AR|115000|68|ph
Lote en venta en Pilar 800 m2 USD 45.000, expensas $ 60.000|AR|45000|800|land
Alquilo monoambiente $450.000 + expensas ($70.000) + 1 mes de depósito|AR|450000|-|apartment
Alquiler: $650.000 (ajuste IPC cuatrimestral)\nExpensas a cargo del inquilino: $95.000|AR|650000|-|-
Venta casa 4 ambientes. Valor USD 210.000. Acepta permuta hasta USD 80.000|AR|210000|-|house
VENDO DEPTO CABALLITO 3 AMB 72 M2 U$D 158000 APTO CREDITO|AR|158000|72|apartment
Preventa deptos desde $2,890,000. Enganche 20%, mensualidades de $15,000|MX|2890000|-|apartment
Rento casa en Juriquilla $18,500 mensuales, incluye mantenimiento|MX|18500|-|house
Casa en renta $22,000 más mantenimiento $1,500, depósito de un mes|MX|22000|-|house
Terreno en venta 1,200 m2 a $850 el m2. Total $1,020,000|MX|1020000|1200|land
Terreno en venta 300 m2, $4,500 por m2|MX|-|300|land
Casa en Mérida, 3 rec, 2.5 baños, terreno 250 m2, construcción 190 m2. $3'450,000|MX|3450000|190|house
Bonita casa en privada, precio $2,750,000.00 M.N., escrituras $120,000 aprox|MX|2750000|-|house
3BR/2BA condo, 1,240 sf, $549,900. HOA dues $412/mo. Taxes $6,800 (2025)|US|549900|115.2|apartment
Just listed! $1.35M | 4 bd | 3.5 ba | 2,980 sqft | 0.18 ac lot|US|1350000|276.85|-
Open house Sunday 1-4pm. $675,000 ($315/sqft). 2,143 sq ft|US|675000|199.09|-
Rent $2,950. First, last and $1,500 security to move in. Townhouse|US|2950|-|house
Seller will contribute $10,000 toward closing costs. Asking $435,000|US|435000|-|-
2 bed flat, £1,850 pcm, deposit £2,134, council tax band D|UK|1850|-|apartment
Offers in excess of £625,000. Service charge approx £2,400 pa, ground rent £250 pa. 780 sq ft flat|UK|625000|72.46|apartment
Semi-detached house. Guide price £450,000 - £475,000|UK|450000|-|house
Cobertura à venda, 180 m² privativos, 240 m² totais. R$ 2.150.000,00 - condomínio R$ 1.450,00 - IPTU R$ 380,00|BR|2150000|180|-
Alugo kitnet mobiliada R$ 1.200 com condomínio e água inclusos|BR|1200|-|apartment
Aluguel R$ 2.300 + cond. R$ 650 + IPTU R$ 90 = total R$ 3.040|BR|2300|-|-
Apto à venda por R$ 480 mil, entrada facilitada em 10x de R$ 5.000|BR|480000|-|apartment
Sobrado 3 suítes, terreno 10x25, 220m² construídos, R$1,2 milhão|BR|1200000|220|house
Ático en venta 345.000€. 92 m² construidos, 80 m² útiles, terraza 35 m²|ES|345000|92|apartment
Se alquila piso 950€/mes, 2 meses de fianza (1.900€), gastos incluidos|ES|950|-|apartment
Piso 3 hab 215.000 € (antes 229.000 €) 88 m2, IBI 320 €, comunidad 45 €/mes|ES|215000|88|apartment
Garaje incluido en el precio. Plaza extra por 18.000 €. Piso en venta 265.000 €|ES|265000|-|apartment
2BR in JLT, AED 1,650,000, 1,180 sqft, service charges AED 16 per sqft, rented at AED 105,000 until March|UAE|1650000|109.63|-
Villa Arabian Ranches 3. Asking AED 4.2M net to seller. Original price AED 2,900,000|UAE|4200000|-|house
Payment plan 60/40. Starting from AED 1.1M. Booking fee AED 20,000|UAE|1100000|-|-
Studio for rent, AED 5,500 monthly, 4 cheques, commission AED 3,300|UAE|5500|-|apartment
Office for rent, 120 m2, USD 2,400 per month|AR|2400|120|office
Local comercial en alquiler 60 m2 $ 900.000|AR|900000|60|commercial
Casa en venta. Precio de lista: USD 250.000. Precio contado: USD 235.000|AR|-|-|house
Depto en venta USD 98.000. Bonificación de USD 3.000 por escritura rápida|AR|98000|-|apartment
Depto. Precio: 120000 USD. Sup. total: 65 m2. Sup. cubierta: 58 m2. Balcón: 7 m2|AR|120000|58|apartment
Living room 25 m2, bedroom 14 m2, kitchen 9 m2. Apartment for sale €210,000|ES|210000|-|apartment
Casa en venta, living de 30 m2, 3 dormitorios, 150 m2, USD 185.000|AR|185000|150|house
Hermoso depto 3 amb Belgrano. Precio USD 175.000. Expensas $120.000. Cochera opcional USD 20.000. 78 m2 totales, 70 cubiertos|AR|175000|78|apartment
Casa quinta en venta, lote 1.200 m2, casa 180 m2, pileta. USD 230.000|AR|230000|180|house
Alquiler temporario Mar del Plata, $ 95.000 por noche, limpieza $ 30.000|AR|95000|-|-
Vendo casa USD 95.000 o permuto por depto de hasta USD 60.000|AR|95000|-|house
Depto 1 dorm. Alquiler $480.000 final. Garantía propietaria. Expensas $60.000|AR|480000|-|apartment
Se renta depa en Roma Norte. $24,000 al mes. Mantenimiento incluido. 85 m2. Un mes de depósito|MX|24000|85|apartment
Casa en venta 3 recámaras. De contado $2,300,000, con crédito $2,450,000|MX|-|-|house
VENTA de casa en coto. $4.8 millones. Cuota mensual del coto $1,900|MX|4800000|-|house
Remato casa! Avalúo $3,200,000, la doy en $2,700,000|MX|2700000|-|house
Departamento en Polanco 145 m2 + 20 m2 de terraza, US$ 890,000|MX|890000|145|apartment
Brick colonial home. Sold in 2019 for $310,000. Now asking $465,000|US|465000|-|house
Condo in Miami Beach, $725K, 1,100 SF, HOA $980 monthly, special assessment $15,000 paid|US|725000|102.19|apartment
Rent: $1,650/month + $150 utilities. Application fee $45 per adult. 1BR apartment 640 sq ft|US|1650|59.46|apartment
2.5 acre lot for sale in Bend, OR. $185,000|US|185000|-|land
For lease: warehouse 12,000 sq ft, $9,500/mo NNN|US|9500|1114.84|warehouse
House 2,400 sqft on 10,000 sqft lot with 500 sqft garage. $560,000|US|560000|222.97|house
Terraced house, OIRO £310,000. Stamp duty from £3,000. EPC D|UK|310000|-|house
Room to rent £650 pcm inc bills. £650 deposit|UK|650|-|-
1 bed flat £1,400 per month (£323 per week), 48 sqm|UK|1400|48|apartment
Casa à venda em Campinas. Terreno 300m², construção 170m². Valor: R$ 750 mil. Aceito carro até R$ 60 mil|BR|750000|170|house
Alugo apto 2 quartos, 65m². Pacote R$ 3.200 (aluguel R$ 2.500 + cond R$ 600 + IPTU R$ 100)|BR|2500|65|apartment
Apartamento 90m² com varanda de 12m². Oportunidade: de R$ 720.000 por apenas R$ 659.000!|BR|659000|90|apartment
Lote em condomínio fechado, 450 m², R$ 280.000, taxa R$ 450/mês|BR|280000|450|land
Piso en Chamberí, 110 m² construidos (95 útiles), 695.000 €. Derrama pendiente 4.000 €|ES|695000|110|apartment
Chalet adosado, parcela de 300 m2, vivienda de 160 m2. 420.000 euros|ES|420000|160|house
Alquiler habitación 450 €/mes, gastos aparte unos 60 €|ES|450|-|-
Villa for sale in Jumeirah, plot 7,000 sqft, BUA 5,400 sqft, 5BR. AED 12.5M. DLD fee 4%|UAE|12500000|501.68|house
1BR for sale AED 1,300,000. Current rent AED 85,000 per year. 750 sqft|UAE|1300000|69.68|-
Office space for sale, 1,500 sq ft, AED 2,250,000 (AED 1,500 per sq ft)|UAE|2250000|139.35|office
Off-plan apartment. 10% down payment AED 120,000. Handover Q4 2027. Price AED 1,200,000|UAE|1200000|-|apartment
Casa en venta. Pagué USD 200.000, vendo en USD 180.000|AR|180000|-|house
Campo 25 hectáreas USD 4.500 por hectárea|AR|-|-|-
Depto a estrenar. Entrega USD 40.000 y saldo en 24 cuotas de USD 1.500. Total USD 76.000|AR|76000|-|apartment
Cozy cottage, 2 beds, rent $1,900, pets $50 extra|US|1900|-|house
Ampliación posible por USD 15.000. Casa 120 m2 USD 130.000|AR|-|120|house
Invertí USD 10.000 en la cocina! Casa en venta USD 190.000|AR|190000|-|house
Kitchen remodel worth $60,000 in 2023. House for sale. $540,000|US|-|-|house
Reformado en 2022 (inversión 45.000 €). Piso en venta. 310.000 €|ES|-|-|apartment
Vendo depto, renta actual $12,000 mensuales, precio $1,800,000|MX|1800000|-|apartment
Impecable semipiso Recoleta, 4 amb c/dep, 140m2. Exp $310.000. U$S 420.000|AR|420000|140|apartment
Alquiler comercial local 90 m2 Av Cabildo. USD 1.800 + IVA. Expensas $ 55.000|AR|1800|90|commercial
Cabaña en alquiler por día $ 60.000, por semana $ 380.000|AR|60000|-|-
Casa Nordelta. Lote 900m2, sup cubierta 320m2, semicubierta 60m2. USD 780.000. Expensas ARS 450.000|AR|780000|320|house
Depto Nueva Córdoba $ 390.000 por mes. Comisión inmobiliaria $ 390.000. Sellado $ 50.000|AR|390000|-|apartment
Venta terreno 10x30 USD 38.000 anticipo 50% y 12 cuotas|AR|38000|-|land
Depa en renta amueblado, $32,000. Póliza jurídica $8,000. Depósito $32,000|MX|32000|-|apartment
Casa sola en venta $6,350,000 MXN, terreno 400 m2, 3 autos, predial al corriente|MX|6350000|-|house
Bodega en renta 500m2, $75/m2|MX|-|500|warehouse
Oficina 80 m2, $25,000 mensuales más IVA y $3,000 de mantenimiento|MX|25000|80|office
Casa en venta de $3,900,000 bajó a $3,600,000|MX|3600000|-|house
Newly renovated duplex. List $799,000. Rents: unit A $2,300, unit B $2,150|US|799000|-|-
Studio apt $1,475/month. Parking $150/month. Pet rent $35|US|1475|-|apartment
Bungalow for sale $329,900. Last sold 2015 for $210,000. Lot 6,000 sqft. 1,320 sqft|US|329900|122.63|house
Up to $15,000 in closing cost assistance! New homes from $389,990|US|-|-|house
Farmland, 40 acres, $320,000 ($8,000/acre)|US|320000|-|-
3 bed terraced house £285,000 freehold, council tax £1,900 a year, 920 sq ft|UK|285000|85.47|house
Double room £175 per week bills included|UK|-|-|-
Apartment 2 bed. Shared ownership £110,000 (25% share), full price £440,000|UK|440000|-|apartment
Chácara 2.000 m² com casa de 150 m². R$ 650.000,00|BR|650000|-|house
Apto 70m² R$ 5.200/m²|BR|-|70|apartment
Casa para alugar R$ 4.500, caução 3 meses, seguro fiança R$ 380|BR|4500|-|house
Venda: R$ 1.390.000. Locação: R$ 6.500. Condomínio R$ 1.980|BR|1390000|-|-
Lançamento! Apartamentos a partir de R$ 289 mil. Subsídio de até R$ 55 mil|BR|289000|-|apartment
Loft 65 m² útiles, 72 m² construidos, 1.150 €/mes, fianza 2 meses, honorarios 1.150 €|ES|1150|72|apartment
Finca rústica 5.000 m² con casa de 120 m², 175.000 €|ES|175000|-|house
Local en traspaso 25.000 €, alquiler 900 €/mes|ES|900|-|commercial
Townhouse for rent AED 180,000 in 2 cheques|UAE|-|-|house
1BR apartment for rent in Dubai Marina, AED 95,000, 4 cheques, 850 sqft|UAE|-|78.97|apartment
Studio for rent in JVC AED 55k yearly 450 sqft 1 bath|UAE|-|41.81|apartment
Penthouse, 3,900 sq ft incl. 900 sq ft terrace, AED 7.9 million|UAE|7900000|362.32|apartment
Plot for sale Dubai South 10,000 sq ft AED 3,800,000|UAE|3800000|929.03|land
Depto en alquiler Villa Crespo, 2 amb. Alquiler inicial: $ 520.000. Ingreso: mes + depósito + honorarios = $ 1.600.000|AR|520000|-|apartment
Casa Funes USD 265.000 / terreno 600 m2 / cubierta 210 m2 / pileta 8x4|AR|265000|210|house
Venta. Dpto 2 dorm. USD 112 mil. Expensas 95 mil pesos|AR|112000|-|apartment
Alquilo casa quinta fin de semana $ 250.000|AR|-|-|house
Departamento 3 ambientes, retasado! Antes USD 145.000 ahora USD 132.000|AR|132000|-|apartment
Casa en venta en Zapopan $5,200,000. Bono de descuento $150,000 este mes|MX|5200000|-|house
Departamento nuevo: 1 rec $1,850,000, 2 rec $2,400,000|MX|-|-|apartment
Se renta casa $14,500 + $500 de vigilancia. Depósito $14,500|MX|14500|-|house
Single story home, 3/2, 1,650 sq ft, built 1987, roof 2021 ($18,000). Asking $359,900|US|359900|153.29|house
Townhome for sale $410,000. Seller credit $5,000. HOA: $210|US|410000|-|house
Apartment available now. $2,050 a month. $300 off first month!|US|2050|-|apartment
Land for sale 5 acres $75,000. Taxes $600/year|US|75000|-|land
Lovely 2 bed cottage in Kent. £365,000. Estate charge £300 pa. Garden 60 sqm. House 84 sqm|UK|365000|84|house
Flat 4, 22 King St, £1,300 pcm. Holding deposit £300. Deposit £1,500|UK|1300|-|apartment
Casa térrea, AT 250m², AC 130m², R$ 530.000|BR|530000|-|house
Apartamento 2 quartos 58m². Avaliado em R$ 400.000, vendo por R$ 350.000|BR|350000|58|apartment
Alugo casa R$ 1.900 mais água e luz. Calção R$ 1.900|BR|1900|-|house
Piso en alquiler 1.200 €. Seguro de impago 400 €. 75 m2|ES|1200|75|apartment
Casa rural 230 m2 + 1.000 m2 de finca, 198.000 €. Reforma estimada 30.000 €|ES|198000|-|house
Apartment 1,050 sqft AED 1.45M ROI 7% rented 95K|UAE|1450000|97.55|apartment
Villa rent 210k AED, 4BR, chiller AED 1,200 monthly|UAE|-|-|house
Short term: AED 450 per night, cleaning AED 200|UAE|450|-|-
Terreno en venta USD 2.500 m2|AR|-|-|land
Piso en venta 95.000 € 60 m²|ES|95000|60|apartment
House for sale $20,000 deposit $450,000 asking|US|450000|-|house
House for sale $450,000 deposit $20,000|US|450000|-|house`
  .trim()
  .split('\n')
  .map((row) => {
    const cells = row.split('|');
    return [cells.slice(0, -4).join('|'), ...cells.slice(-4)] as [string, string, string, string, string];
  });

describe('whole pasted listings', () => {
  it.each(LISTINGS)('reads every field of: %s', (_name, market, text, fields) => {
    const l = parseListingTextRegex(text, market);
    const found: Fields = {
      address: l.address,
      neighborhood: l.neighborhood,
      price: l.priceCents == null ? undefined : l.priceCents / 100,
      currency: l.currency,
      operationType: l.operationType,
      propertyType: l.propertyType,
      beds: l.beds,
      baths: l.baths,
      m2: l.m2,
      parkingSpots: l.parkingSpots,
      amenities: l.amenities,
    };
    expect(found).toEqual(fields);
    // A street on the first line stays out of the public title.
    const first = text.split('\n')[0]!;
    expect(l.title ?? '').toBe(/Elm St|Harbor Dr/.test(first) ? '' : first.replace(' México 1200', ''));
  });
});

describe('price, area and type of a pasted listing', () => {
  it.each(HOMES)('%s (%s) is %s, %s m², %s', (raw, market, price, m2, type) => {
    const l = parseListingTextRegex(raw.replaceAll('\\n', '\n'), market);
    expect([l.priceCents == null ? '-' : String(l.priceCents / 100), String(l.m2 ?? '-'), l.propertyType ?? '-']).toEqual([
      price,
      m2,
      type,
    ]);
  });
});

it.each([
  ['label first', 'House for sale\nBedrooms\n3\nBathrooms\n2\n$450,000'],
  ['number first', 'House for sale\n3\nBedrooms\n2\nBathrooms\n$450,000'],
])('reads a column of counts with the %s', (_name, text) => {
  expect(parseListingTextRegex(text, 'US')).toMatchObject({ beds: 3, baths: 2, priceCents: 45_000_000 });
});

it.each([
  ['Beds: 3 Baths: 2.5 Sqft: 1800', 3, 2.5],
  ['Bedrooms: 4 Bathrooms: 2.5', 4, 2.5],
  ['Beds: 4\tBaths: 2.5', 4, 2.5],
  ['Beds: 3 Baths: 2 Sqft: 1800', 3, 2],
  ['Recámaras: 3 Baños: 2.5 Estacionamientos: 2', 3, 2.5],
  ['3 bed 2.5 bath 1800 sqft', 3, 2.5],
  ['Bedrooms 4 Bathrooms 2.5', 4, 2.5],
  ['Bedrooms 4 Bathrooms 3 Garage 2', 4, 3],
  ['Dormitorios 3 Baños 2 Cocheras 1', 3, 2],
  ['Habitaciones 3 Baños 2 Superficie 90 m²', 3, 2],
  ['Beds\n3\nBaths\n2\nSqft\n1,800', 3, 2],
  ['Bedrooms\n4\nBathrooms\n5\nSize\n3,200 sqft', 4, 5],
  ['Dormitorios\n3\nBaños\n2\nCocheras\n1\nSuperficie\n90 m²', 3, 2],
  ['3\nBeds\n2\nBaths\n1,800\nSqft', 3, 2],
  ['Garage 2 bedrooms 3 baths', 2, 3],
  ['3 bedrooms 2 bathrooms 1,800 sqft', 3, 2],
])('reads the counts of "%s"', (line, beds, baths) => {
  expect(parseListingTextRegex(`House for sale in Austin\n${line}`, 'US')).toMatchObject({ beds, baths });
});


it('names the outdoor space as the text does', () => {
  const read = (t: string) => parseListingTextRegex(t, 'AR').amenities;
  expect(read('PH en venta en Villa Crespo\nPatio con parrilla y terraza propia')).toEqual(['Terrace', 'Patio', 'BBQ']);
  expect(read('Casa com terraço e jardim')).toEqual(['Terrace', 'Garden']);
});
