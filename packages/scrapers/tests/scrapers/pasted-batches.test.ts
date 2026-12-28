import { describe, expect, it } from 'vitest';
import { parseListingTextRegex } from '../../src/scrapers/parse-listing-text';

/**
 * Whole listings with expected values written before the parser ran on them.
 * A field may stay empty where the text is hard; it may never be wrong.
 * market|operation|price|currency|type|m²|bedrooms|text, `-` for empty.
 */
const BATCHES: Record<string, string> = {
  'batch 1': String.raw`US|sale|425000|USD|-|171.87|3|123 Maple St, Austin, TX 78704\n$425,000\n3 bd | 2 ba | 1,850 sqft\nHOA $45/mo
US|sale|750000|USD|house|222.97|4|$750,000\n4 bd | 3 ba | 2,400 sqft\n88 Birch Ln, Raleigh, NC 27601\nHouse for sale\nEst. payment: $4,980/mo
US|sale|389000|USD|apartment|92.9|2|Condo at Harbor Point\nAsking $389,000\nHOA dues $420/mo\n2 bd / 2 ba / 1,000 sq ft
US|rent|2150|USD|apartment|88.26|2|The Reserve at Oak Hill\n2 bed 2 bath apartment 950 sqft\n$2,150/mo\nParking $75/mo\nPets ok
US|rent|1895|USD|apartment|-|2|2 bedroom apartment\nThe Domain\n$1,895 - $2,250 per month
US|sale|615000|USD|house|209.03|4|Zestimate®: $628,400\nListed for $615,000\nSingle family home for sale\n4 beds 3 baths 2,250 sqft\nBuilt 1994
US|sale|299900|USD|house|130.06|3|Welcome home! Charming 3 bedroom house, 1,400 sqft, for sale at $299,900. Taxes $3,100/yr.
US|rent|1450|USD|apartment|-|1|Welcome home! Bright 1 bedroom apartment for rent. $1,450 monthly, $500 deposit.
US|sale|535000|USD|house|-|3|Your dream home awaits in Flat Rock, NC. 3BR house, $535,000. Est. $3,350/mo
US|sale|210000|USD|land|-|-|5 acre lot for sale near Lake House Rd. $210,000. Property tax $900/yr
US|sale|1290000|USD|house|315.87|5|PRICE IMPROVEMENT! Was $1,350,000 NOW $1,290,000. 5 bd 4 ba townhouse, 3,400 sqft
US|rent|3200|USD|house|-|3|Townhome for rent in Plano - $3,200/month. Security deposit $3,200. 3 beds.
US|sale|475000|USD|apartment|-|2|Investor special: condo for sale, currently rented at $2,400/mo. 2 beds. $475,000
US|rent|-|-|apartment|-|-|Studio apartment downtown. $395 per week, utilities included
US|temporary|185|USD|house|-|2|Vacation rental: cozy beach cottage, 2 beds, $185 per night, cleaning fee $95
US|sale|-|-|house|-|3|New construction homes for sale. 3 bedroom homes. Call for pricing.
US|sale|350000|USD|house|-|3|Homes for sale from $350,000 to $480,000 in Cedar Park. 3 beds
US|sale|689000|USD|-|185.81|3|Offered at $689,000 ($345/sqft)\n3bd 2.5ba 2,000sf\nLot: 0.21 ac\nHOA: None
US|sale|259000|USD|house|-|2|2 bed bungalow. $259k. Roof replaced 2022 for $14,000. For sale by owner.
US|rent|2700|USD|house|167.23|3|For Rent: 3BR house, 1,800 sq ft. Rent: $2,700. Pet rent: $50/mo. Application fee: $40.
AR|sale|132000|USD|apartment|-|-|VILLA URQUIZA - Departamento 3 ambientes en venta\nUSD 132.000
AR|rent|700000|ARS|apartment|-|-|Villa Crespo. Depto 2 amb en alquiler $700.000 + expensas $95.000
AR|rent|600000|ARS|apartment|-|-|Alquilo depto\n$600.000 - $700.000 por mes\nBelgrano
AR|rent|850000|ARS|-|-|-|Alquilo 2 ambientes en Villa Crespo. $850.000 mensuales
AR|sale|98000|USD|ph|60|2|Villa Devoto\nVenta PH 3 amb, 2 dormitorios, 60 m2\nU$S 98.000
AR|sale|175000|USD|commercial|120|-|VILLA LUGANO\nLocal comercial en venta 120 m2\nUSD 175.000
AR|sale|145000|USD|apartment|72|-|VENTA DEPTO 3 AMB\n📍 Gorriti 4800\nBarrio: Palermo\n72 m2\nUSD 145.000
AR|sale|89000|USD|apartment|-|1|La casa de tus sueños! Departamento 1 dormitorio en venta, USD 89.000, apto crédito
AR|sale|320000|USD|house|210|4|Casa en venta en Villa Allende, 4 dormitorios, lote 600 m2, cubierta 210 m2, USD 320.000
AR|rent|480|USD|apartment|45|-|Monoambiente en alquiler Puerto Madero 45 m2 USD 480 por mes. Expensas $ 160.000 por mes
AR|sale|67500|USD|land|450|-|Lote en Villa Carlos Paz 450 m2. Venta USD 67.500. Expensas del barrio $ 40.000/mes
AR|temporary|55|USD|apartment|-|-|Alquiler temporario Recoleta, depto 2 amb, USD 55 por noche
AR|sale|210000|USD|house|-|3|Dueño vende casa 3 dorm. Valor USD 210.000. Recibo menor hasta USD 90.000
AR|rent|1200000|ARS|house|-|3|Alquiler casa 3 dormitorios zona Villa del Parque $1.200.000. Depósito $1.200.000. Honorarios $ 600.000
AR|sale|240000|USD|-|-|-|Zona Tribunales. Edificio categoría. En venta. U$D 240.000. ABL $ 35.000 por mes
AR|rent|350000|ARS|office|40|-|Oficina en alquiler Microcentro 40 m2\n$ 350.000 + IVA\nExpensas: $ 80.000
AR|sale|120000|USD|apartment|68|2|Depto en venta. Retasado: antes USD 135.000, ahora USD 120.000. 2 dormitorios. 68 m² cubiertos, 74 m² totales
AR|sale|99000|USD|apartment|-|-|Hogar dulce hogar! Venta depto 2 ambientes Flores USD 99.000 escucho ofertas
AR|sale|-|-|house|-|3|Casa en venta 3 dormitorios en Villa Ballester. Consultar precio.
MX|sale|3450000|MXN|house|180|3|Casa en venta en Villas del Mesón, Juriquilla. 3 recámaras, construcción 180 m2, terreno 220 m2. $3,450,000 MXN
MX|sale|2100000|MXN|apartment|85|2|Tu próxima casa te espera: departamento en venta, 2 recámaras, 85 m2, $2,100,000
MX|rent|14500|MXN|apartment|-|2|Se renta depa 2 recámaras col. Del Valle $14,500 al mes. Mantenimiento $1,200 mensual
MX|rent|12000|MXN|house|-|3|Rento casa 3 recs. Renta de $12,000 a $13,500 mensuales según amueblado
MX|sale|1850000|MXN|house|-|3|Casa en preventa desde $1,850,000 hasta $2,300,000. 3 recámaras. Apartado de $15,000
MX|sale|5900000|MXN|house|310|4|Residencia en venta $5.9 mdp\nCasa de 4 recámaras\n310 m2 de construcción\nCuota de mantenimiento $2,800/mes
MX|sale|890000|MXN|land|500|-|Terreno en venta 500 m2 en Tulum, $890,000. Mensualidades desde $9,500
MX|rent|38000|MXN|commercial|95|-|Local comercial en renta 95 m2, $38,000 + IVA mensuales
MX|temporary|2400|MXN|house|-|3|Renta vacacional casa en Acapulco 3 recámaras $2,400 por noche
MX|sale|4200000|MXN|house|-|3|OPORTUNIDAD casa en Lomas Verdes, 3 recámaras, avalúo $4,800,000, se vende en $4,200,000
ES|rent|900|EUR|apartment|-|-|Alquiler pisos 900 € - 1.200 €/mes
ES|sale|345000|EUR|apartment|82|2|La casa de tus sueños! Piso en venta en Chamberí, 82 m², 2 habitaciones, 345.000 €
ES|sale|289000|EUR|apartment|95|3|Piso en venta en Villa de Vallecas\n289.000 €\n3 hab. | 95 m² | 4ª planta\nComunidad 70 €/mes
ES|rent|1100|EUR|apartment|60|2|Piso en alquiler\n1.100 €/mes\n60 m² 2 hab.\nFianza 2.200 €
ES|sale|520000|EUR|house|180|4|Chalet adosado en venta, 4 dormitorios, 180 m² construidos, parcela 250 m². 520.000 €. Antes 560.000 €
ES|sale|150000|EUR|commercial|110|-|Local en venta 110 m² junto a la Plaza Mayor 150.000 €
ES|rent|650|EUR|apartment|40|-|Estudio de 40 m² en alquiler, 650 € al mes, gastos 45 €/mes aparte. Apartamento amueblado
ES|sale|210000|EUR|apartment|-|3|Bajada de precio: 210.000 € (antes 229.000 €). Piso en venta, 3 habitaciones
ES|temporary|95|EUR|apartment|-|1|Apartamento turístico, alquiler vacacional, 1 dormitorio, 95 € por noche
ES|sale|78000|EUR|land|800|-|Parcela en venta, 800 m², 78.000 €
BR|sale|580000|BRL|apartment|74|2|Apartamento à venda na Vila Mariana, 74 m², 2 quartos\nR$ 580.000\nCondomínio R$ 890/mês\nIPTU R$ 210/mês
BR|rent|3200|BRL|apartment|65|2|Apartamento para alugar 65 m² 2 quartos R$ 3.200/mês + condomínio R$ 750
BR|sale|1250000|BRL|house|220|4|Sobrado à venda em condomínio fechado, 4 quartos, 220 m² construídos, terreno 300 m². R$ 1,25 milhão
BR|sale|399000|BRL|apartment|-|2|A casa dos seus sonhos! Apto 2 dormitórios à venda por R$ 399.000,00
BR|rent|2500|BRL|house|-|3|Aluguel de R$ 2.500 a R$ 2.900 por mês. Casa 3 quartos em Venda Nova
BR|sale|185000|BRL|land|360|-|Terreno à venda 360 m² R$ 185.000, IPTU 2024 R$ 420
BR|sale|720000|BRL|apartment|98|3|Apartamento 98m² 3 quartos. De R$ 760.000 por R$ 720.000. Condomínio com 24h de portaria
BR|temporary|450|BRL|house|-|4|Casa de temporada em Búzios, 4 quartos, diária R$ 450
BR|rent|1900|BRL|apartment|-|1|Kitnet para locação. Aluguel R$ 1.900. Caução R$ 5.700. 1 quarto
BR|sale|2300000|BRL|apartment|180|4|Cobertura no Leblon\nApartamento 4 quartos, 180 m²\nVenda R$ 2.300.000\nIPTU R$ 9.800/ano
UAE|rent|-|-|apartment|74.32|1|1 bedroom apartment for rent in JLT, 800 sqft, AED 95,000 yearly
UAE|rent|8500|AED|apartment|-|1|Furnished 1BR apartment for rent, AED 8,500 monthly, bills included
UAE|sale|2350000|AED|apartment|116.13|2|High Rental Yield | 2BR Apartment for Sale in Marina | 1,250 sqft | AED 2,350,000
UAE|sale|4900000|AED|house|297.29|4|Villa for sale in Arabian Ranches 2, 4 bedrooms, BUA 3,200 sqft, plot 4,800 sqft, AED 4.9M
UAE|sale|1100000|AED|apartment|-|1|Holiday home in JBR, 1 bedroom apartment. Selling price AED 1,100,000. Service charge AED 14,000/yr
UAE|sale|1250000|AED|apartment|-|1|Payment plan: 20% down payment AED 250,000. 1 bed apartment for sale, AED 1,250,000
UAE|rent|-|-|house|-|3|Townhouse to rent in Damac Hills, 3 beds, AED 180,000 per year, 4 cheques
UAE|temporary|420|AED|apartment|-|-|Short term rental studio in Downtown AED 420 per night
UAE|sale|1700000|AED|apartment|-|2|Tenanted until Dec at AED 110,000 per year. 2BR apartment for sale AED 1,700,000
UAE|sale|3100000|AED|office|185.81|-|Office for sale in Business Bay, 2,000 sqft, AED 3,100,000 (AED 1,550/sqft)
UK|rent|1300|GBP|apartment|-|2|2 bed flats to rent\n£1,300 - £1,550 pcm
UK|sale|425000|GBP|apartment|-|2|Flat, 2 bedrooms, £425,000. Service charge £150 per month. 999 year lease
UK|sale|265000|GBP|apartment|65.03|2|Your perfect first home! 2 bed flat for sale, 700 sq ft. Guide price £265,000
UK|rent|1950|GBP|apartment|-|1|1 bed flat to let £450 pw (£1,950 pcm). Deposit £2,250. Council tax band C
UK|rent|-|-|apartment|-|-|Studio flat to let £275 pw all bills included, 1 bathroom
UK|sale|575000|GBP|house|130.06|3|Semi-detached house, 3 bedrooms, 1,400 sq ft, offers over £575,000, estate charge £25 per month
UK|sale|340000|GBP|house|-|3|£340,000\n3 bedroom terraced house for sale\nStamp duty: £4,500\nMonthly mortgage payments: £1,640
UK|sale|1200000|GBP|house|-|5|Detached house for sale, 5 bed, £1.2 million. Garden 0.3 acre. Home office.
UK|rent|850|GBP|house|-|1|Holiday home owners welcome: 1 bed house to rent £850 pcm in Welcome Street
UK|sale|195000|GBP|apartment|-|1|Apartment for sale: 1 bed, fixed price £195,000, currently let at £900 pcm
AR|sale|3500|USD|land|1000|-|Terreno en venta 1.000 m2 en Villa Elisa. USD 3.500
US|rent|2495|USD|house|-|3|Now leasing! 3 bed ranch home for rent $2,495/mo. First month $500 off
MX|sale|6800000|MXN|house|-|4|VILLA EN VENTA en Puerto Escondido, 4 recámaras, $6,800,000 pesos
ES|sale|1450000|EUR|house|400|5|Villa en venta en Marbella, 5 dormitorios, 400 m2 construidos, 1.450.000 €
AR|sale|82000|USD|apartment|42|1|📍 Villa Crespo\nDepto 1 dormitorio 42 m2\nVENTA USD 82.000
UAE|sale|975000|AED|apartment|60.39|1|📍 Jumeirah Village Circle\n1BR apartment | 650 sqft | AED 975,000 | For sale
BR|sale|310000|BRL|house|90|2|📍 Rua das Flores, 120 - Centro\nCasa à venda 2 quartos 90 m²\nR$ 310 mil
US|sale|1050000|USD|house|260.13|4|4 bed 3 bath 2,800 sqft house\nPrice: $1.05M\nPrice cut: $25K (3/12)\nEst. payment: $6,410/mo
UK|sale|650000|GBP|apartment|85.47|2|Penthouse apartment, 2 beds, 920 sq ft, £650,000 - £675,000. For sale`,
  'batch 2': String.raw`AR|sale|165000|USD|house|140|3|Hola! te paso la info 👋 es una casa de 3 dormitorios, 140 m2 cubiertos, la venden en USD 165.000, acepta crédito
AR|rent|480000|ARS|apartment|38|1|*DEPTO 1 DORMITORIO* 🏠\n💰 $480.000 x mes\n💡 expensas $75.000\n📐 38m2\n📍 Av. Colón 1250, Córdoba\nAlquiler por 24 meses
AR|sale|72500|USD|apartment|41|-|DEPTO 2 AMB CABALLITO | 41 M2 | USD 72.500 | EXP $68.000 | VENTA
AR|rent|1100|USD|house|-|4|Alquiler anual casa en country 4 dorm USD 1.100 mensuales mas expensas ($420.000 aprox)
AR|sale|39900|USD|land|300|-|LOTES EN VILLA GIARDINO!! 300 m2 desde USD 39.900. Venta directa, financiacion 36 cuotas de USD 850
AR|sale|1250000|USD|house|600|5|Mansión en venta San Isidro. Casa 5 dormitorios. 600 m² cubiertos sobre lote de 1.800 m². U$S 1.250.000
AR|sale|105000|USD|apartment|55|-|Dto. en venta. Superficie total\n55 m²\nPrecio\nUSD 105.000\nExpensas\n$ 98.000\nTipo\nDepartamento
AR|rent|620000|ARS|-|-|-|Precio de alquiler $620.000. Ajuste trimestral por ICL. Expensas incluidas. Tel 11 4567-8900
AR|sale|130000|USD|commercial|85|-|Fondo de comercio? No, se vende el local comercial con renta. 85 m2. USD 130.000. Renta actual $ 900.000
AR|sale|215000|USD|ph|110|3|PH EN VENTA AL FRENTE PLANTA ALTA 3 DORM TERRAZA PROPIA 40M2 CUBIERTA 110M2 USD 215.000 S/EXPENSAS
AR|sale|88000|USD|apartment|-|-|Venta: depto 2 ambientes, a metros del Hospital Italiano. Valor de publicación USD 88.000 (valor mercado USD 95.000)
AR|temporary|90000|ARS|house|-|2|Casa quinta por día $ 90.000, alquiler temporario fines de semana, 2 dormitorios, pileta
AR|rent|530000|ARS|apartment|50|2|2 dorm, 50 mts2, piso 7, depto luminoso, alquiler $ 530.000.-, exp $ 60.000.-, disponible 1/3
AR|sale|300000|USD|-|-|-|Edificio en block, venta en block USD 300.000, renta 7% anual
AR|sale|149000|USD|house|-|3|Vendo o permuto casa 3 dormitorios en Villa Mercedes, tomo auto hasta USD 20.000, precio USD 149.000
AR|sale|64000|USD|apartment|33|1|Monoambiente divisible 33m² Congreso, a estrenar. Venta USD 64 mil. Amoblado + USD 3 mil. 1 dormitorio
MX|sale|2750000|MXN|house|165|3|casa en venta en queretaro, 3 recamaras 2.5 baños, 165 m2 const, 120 m2 terreno, 2,750,000 pesos, acepto infonavit
MX|rent|9800|MXN|apartment|-|2|RENTO DEPTO 2 REC CERCA DE METRO. $9,800 MENSUAL. DEPOSITO $9,800. INVESTIGACION $950
MX|sale|1390000|MXN|apartment|58|2|Departamento nuevo\n58 m²\n2 rec | 1 baño\n$1,390,000 MXN\nEnganche $139,000 MXN\nMensualidad $14,200 MXN\nEn venta
MX|sale|7800000|MXN|house|420|4|Hermosa residencia: casa en venta, 4 recámaras, 420 m² construidos, 500 m² terreno. De $8,200,000 baja a $7,800,000
MX|rent|45000|MXN|office|150|-|Oficinas en renta Insurgentes Sur 150 m2 $45,000 mensuales mas IVA, 3 cajones
MX|sale|3200000|MXN|commercial|210|-|Venta local comercial 210 m2. Precio: $3.2 millones. Genera $25,000 mensuales de renta
MX|rent|1200|USD|apartment|90|2|Depa amueblado en renta, 2 recámaras, 90 m2, USD $1,200 al mes, 1 mes de depósito USD $1,200
MX|sale|450000|USD|house|-|3|Beachfront house for sale in Sayulita, 3 bedrooms, USD 450,000, HOA USD 250/month
MX|temporary|1800|MXN|apartment|-|2|Depa por noche en Cancún, renta vacacional, 2 recámaras, $1,800 la noche, depósito $3,000
MX|sale|980000|MXN|house|-|2|Casa de interés social, 2 recámaras, en venta. Contado $980,000. Predial $1,200 al año
MX|rent|22000|MXN|warehouse|300|-|Bodega en renta 300 m2, $22,000 al mes, vigilancia $1,500
MX|sale|12500000|MXN|land|10000|-|Terreno industrial 10,000 m2 en venta $12,500,000 ($1,250 por m2)
MX|sale|5400000|MXN|house|-|3|Nueva casa en venta en Villas de Irapuato!! 3 recamaras $5,400,000 a tratar
MX|rent|16000|MXN|house|-|3|Casa en renta, 3 rec, $16,000. Se solicita póliza $4,500 y aval. Villa Coapa
ES|sale|265000|EUR|apartment|90|3|Vendo piso de 3 habitaciones, 90 metros cuadrados, zona Ruzafa. Pido 265.000 euros. Gastos de comunidad 60 euros
ES|rent|1350|EUR|apartment|75|2|Se alquila piso amueblado 2 hab 75m2. Precio 1.350€. Mes en curso + 2 fianzas = 4.050€
ES|sale|1100000|EUR|house|320|5|Casa independiente en venta 320 m² construidos 5 hab parcela 900 m² 1.100.000 € 3.438 €/m²
ES|sale|179000|EUR|apartment|65|2|Particular vende piso reformado (inversión reciente), 65 m² útiles, 2 dormitorios, ascensor, 179.000€ negociables, IBI 310€
ES|rent|480|EUR|apartment|-|-|Habitación en piso compartido? No: loft... Alquiler 480 €/mes, 1 mes de fianza
ES|sale|95000|EUR|house|140|3|Casa de pueblo para reformar, venta, 140 m², 3 dormitorios, 95.000 €, a 2 km de Villa de Ves
ES|rent|2200|EUR|commercial|180|-|Local comercial en alquiler, 180 m², 2.200 €/mes + IVA. Traspaso 30.000 €
ES|sale|412000|EUR|apartment|101|3|Ático en venta con terraza de 45 m². 101 m² construidos. 3 dormitorios. PVP 412.000 €. Garaje opcional 25.000 €
ES|temporary|700|EUR|house|-|3|Casa rural, alquiler vacacional, 3 dormitorios, 700 € por semana
ES|sale|55000|EUR|-|-|-|Nuda propiedad. En venta 55.000 €. Renta vitalicia no incluida
BR|sale|465000|BRL|apartment|68|2|Vendo apto 68m2, 2 dorms sendo 1 suite, 1 vaga, R$465.000,00, cond R$ 620,00, iptu R$ 95,00
BR|rent|2200|BRL|apartment|45|1|ALUGA-SE APARTAMENTO 1 QUARTO 45M² - ALUGUEL R$2.200,00 - CONDOMÍNIO R$580,00 - IPTU R$60,00 - TOTAL R$2.840,00
BR|sale|980000|BRL|house|180|3|Casa térrea à venda no Jardim Europa, 3 quartos, AC 180 m² construídos, AT 250 m² de terreno, R$ 980 mil, aceita permuta por apto até R$ 400 mil
BR|sale|259900|BRL|apartment|44|2|Na planta! Apartamento 2 quartos 44m² a partir de R$ 259.900. Entrada em 60x de R$ 499. Venda direta
BR|rent|6500|BRL|commercial|140|-|Loja comercial para alugar 140 m² R$ 6.500/mês IPTU R$ 480/mês
BR|temporary|380|BRL|apartment|-|2|Apartamento temporada Guarujá 2 quartos diária R$ 380 mínimo 3 noites taxa de limpeza R$ 150
BR|sale|1750000|BRL|house|400|4|Chácara? Não: casa em condomínio, 4 suítes, 4 quartos, 400m² de área construída, venda por R$ 1.750.000. Condomínio R$ 1.100
BR|sale|95000|BRL|land|250|-|Lote 250m² em Venda Nova do Imigrante. Vendo por R$ 95.000,00
BR|rent|1500|BRL|house|-|2|Casa 2 quartos pra alugar no bairro Vila Nova valor 1.500 reais por mês, 3 meses de caução
BR|sale|640000|BRL|apartment|89|3|Valor de venda\nR$ 640.000\nCondomínio\nR$ 1.020 /mês\nIPTU\nR$ 2.400 /ano\nApartamento\n89 m²\n3 quartos
UAE|rent|-|-|apartment|-|2|2BR for rent Dubai Marina 140k yearly, AED 140,000 / year, apartment chiller free
UAE|rent|-|-|apartment|120.77|2|Apartment\nAED 160,000/yr\n2 beds 3 baths 1,300 sqft\nFor rent
UAE|sale|1450000|AED|apartment|88.26|1|1 Bed | High Floor | Apartment for sale | 950 sqft | AED 1,450,000 | Service charge AED 18/sqft
UAE|sale|12750000|AED|house|603.87|5|Signature villa for sale. Beds 5. Built-up area: 6,500 sq.ft. Plot size: 10,200 sq.ft. AED 12.75M
UAE|sale|680000|AED|apartment|-|-|Studio for sale, asking AED 680,000, rented for AED 52,000, vacating notice served
UAE|rent|11000|AED|house|-|3|Villa for rent, 3 bedrooms, AED 11,000 per month (AED 132,000 per year)
UAE|sale|2100000|AED|house|-|3|Townhouse resale: 3 bedrooms, original price AED 1,900,000, selling price AED 2,100,000, for sale
UAE|rent|6000|AED|office|46.45|-|Fitted office for rent 500 sqft AED 6,000 monthly
UAE|sale|890000|AED|apartment|-|1|OFF PLAN for sale 1 bedroom apartment starting AED 890,000 booking AED 20,000 1% monthly plan
UAE|temporary|300|AED|apartment|-|-|Holiday let studio apartment, AED 300 daily, deposit AED 500
US|rent|1750|USD|apartment|69.68|1|Apt 4C for rent, 1BR/1BA, ~750 sq ft, heat included, $1,750. First, last + $1,750 security. No fee!
US|sale|819000|USD|house|241.55|4|MLS# 2298841\nHouse for Sale\n$819,000\n4 Beds\n2.5 Baths\n2,600 Sq Ft\n$315 / Sq Ft\nLot Size 7,405 Sq Ft\nYear Built 1978
US|sale|1395000|USD|apartment|116.13|2|Penthouse condo for sale at The Mills House, 2 beds, 1,250 sq ft. $1,395,000. Common charges $1,150/mo. Taxes $980/mo
US|sale|189900|USD|house|-|3|Manufactured home for sale, 3 bed, $189,900, lot rent $650/mo
US|rent|2300|USD|house|-|3|3 bedroom house available for rent June 1. $2300/month, $2300 deposit, 12 month lease, garage extra $100
US|rent|4200|USD|commercial|167.23|-|Commercial space for lease 1,800 sq ft $4,200/mo
US|sale|95000|USD|land|-|-|Vacant land for sale: 2.3 acres off County Rd 12, $95,000, seller financing $5,000 down
US|temporary|1250|USD|house|-|4|Lake cabin, vacation rental, 4 bedrooms, $1,250 a week in summer. The whole house is yours!
US|sale|540000|USD|house|-|-|Duplex for sale! $540,000. Each unit rents for $1,900/month. House 1960s brick
US|sale|329000|USD|apartment|78.97|2|Sweet condo, 850 sf, 2BD/1BA. Listing price 329,000 USD. For sale as is. Special assessment $4,500 due at closing
US|sale|725000|USD|house|-|4|Open House Sat 1-3! 4BR colonial house for sale. List $725,000. Last sold for $410,000 in 2011.
US|rent|995|USD|apartment|-|1|Move in special!! 1 bedroom apartments $995 - $1,095 / month. $99 deposit. Rent today
UK|sale|250000|GBP|apartment|-|1|1 bedroom apartment for sale\n£250,000\nGround rent: £200 per annum\nService charge: £1,350 per annum\nLease 120 years
UK|sale|895000|GBP|house|185.81|4|Detached house 4 beds 2,000 sq ft Offers in region of £895,000 for sale by Smith & Co, open day 12 May
UK|rent|2400|GBP|house|-|3|3 bed house to rent. £2,400 per calendar month, holding deposit £553, available now
UK|rent|1200|GBP|apartment|-|1|One off opportunity: 1 bed flat, rent £1,200pcm (was £1,300pcm)
UK|rent|-|-|office|92.9|-|Office to let, 1,000 sq ft, £24,000 pa plus VAT
UK|sale|160000|GBP|apartment|-|2|Flat for sale 2 bedrooms. Auction guide £160,000+. Buyers premium £6,000
UK|rent|975|GBP|apartment|-|-|Studio apartment to rent, £975 per month (£225 per week) council tax incl.
UK|sale|435000|GBP|house|-|3|Chain free 3 bed semi house, for sale. £435,000 (reduced from £450,000)
UK|sale|1500000|GBP|house|-|6|Country house for sale, six acres, 6 bedrooms. Price £1.5m. Cottage let at £850 pcm
UK|sale|300000|GBP|land|-|-|Building plot for sale with planning, £300,000, CIL payable £18,000
AR|sale|92000|USD|apartment|47|-|Oportunidad inversor! departamento con inquilino, paga $ 400.000 por mes. Se vende USD 92.000. 47m2
AR|sale|110000|USD|apartment|-|-|Depto Barrio Casa Grande en venta, dólares 110.000
MX|sale|1600000|MXN|house|-|2|Venta de casa en Fracc. Las Villas, 2 recámaras, $1,600,000. Avaluo $1,750,000. Escrituras aparte $95,000
ES|sale|330000|EUR|apartment|-|2|Precio: 330.000 € - Piso en venta - 2 dormitorios - Hipoteca desde 1.150 €/mes
BR|rent|1800|BRL|apartment|-|2|Alugo ap 2 qts. Aluguel 1.800,00 + cond 450,00. Apartamento reformado. R$ 1.800,00 só o aluguel, 2 quartos
UK|sale|210000|GBP|apartment|56.21|1|£210,000 1 bed flat for sale 605 sq ft (56 sq m), garage available separately £15,000
US|sale|465000|USD|house|176.52|3|Home for sale in Boulder City: 3 bed, 2 bath, 1,900 sq ft. $465,000. Solar lease $120/mo. Great for a home office!
US|rent|1600|USD|apartment|-|2|Rent $1,600-1,750, 2 bedroom flat, near campus, utilities $120 avg
AR|sale|76000|USD|apartment|40|1|Vendo departamento en Villa del Parque de 1 dormitorio: 40 m2 + balcón 4 m2. USD 76.000 (USD 1.900/m2)
MX|sale|2990000|MXN|apartment|77|2|Loft/depto en venta 77 m² + 12 m² terraza, 2 recámaras, desde $2,990,000 a $3,400,000
ES|rent|800|EUR|apartment|-|1|Apartamento 1 dormitorio en alquiler de septiembre a junio 800 €/mes (temporada escolar no turístico), 800 € de fianza
BR|sale|530000|BRL|house|120|3|Casa geminada, 3 quartos, 120 m², à venda R$ 530.000 ou R$ 550.000 mobiliada
UAE|sale|5200000|AED|house|334.45|4|Corner villa for sale, BUA 3,600 sq ft, 4BR+maid, net AED 5.2 million, 2% commission AED 104,000
UK|rent|1650|GBP|apartment|-|2|Lovely home from home! 2 bed apartment to let, £1,650 pcm, pets considered £25 pcm extra`,
  'batch 3': String.raw`US|sale|448000|USD|house|181.16|3|📍 77 Cedar Ct, Boise, ID\n🏡 House for sale\n💵 $448,000\n🛏 3 🛁 2\n3 bed 2 bath 1,950 sq ft\nHOA: $35/month
US|sale|1150000|USD|house|278.71|5|Priced to sell at $1,150,000, this 5-bedroom house offers 3,000 square feet of living space on a 10,500 square foot lot. For sale by owner.
US|rent|2050|USD|apartment|78.97|2|Available now: 2-bedroom apartment for rent, 850 square feet, $2,050 per month plus $60 trash and water.
US|sale|399000|USD|house|-|3|3bd/2ba house for sale, seller paid $342,000 in 2021, now asking $399,000 firm
US|sale|275000|USD|apartment|-|1|One owner condo for sale, 1 bedroom. $275,000 w/ $1,200 quarterly fee
US|rent|1399|USD|apartment|-|1|Apartments for rent starting at $1,399/mo\n1 bed from $1,399\n2 bed from $1,799
US|sale|620000|USD|house|-|4|Just reduced by $15,000! 4 bedroom house for sale now $620,000. Down payment as low as $21,700.
US|rent|3500|USD|office|139.35|-|Office for lease: 1,500 SF, $3,500 per month gross, $28/SF/yr
US|sale|82000|USD|land|-|-|Lots for sale in Pine Creek, $82,000 each, HOA $300 a year
US|sale|510000|USD|house|204.39|4|House for sale 2,200 sqft 4BR 2.5BA. Appraised at $525,000. Price: $510,000. Rental comps $2,900/mo
US|temporary|240|USD|apartment|-|1|Short-term 1 bedroom condo near the beach, $240/night, $1,500/week, 3 night min
US|rent|2600|USD|house|-|3|House for rent 3 br. Rent is $2,600 a month. Total due at signing $7,800.
US|sale|899000|USD|apartment|111.48|2|LOFT FOR SALE $899,000 | 1,200 SF | 2BR | CC $1,020 | RE TAX $860
US|sale|365000|USD|house|-|3|Bungalow, 3 beds, for sale: $365K; comps sold for $380K-$400K
US|rent|1100|USD|-|-|-|Room for rent $1,100/mo utilities split about $80
MX|sale|1950000|MXN|apartment|72|2|VENDO DEPARTAMENTO\n📍 Col. Narvarte\n💲1,950,000\n🛏 2 recámaras\n📐72 m2\nPrecio $1,950,000 pesos
MX|sale|3890000|MXN|house|198|3|Casa nueva en venta, 3 recamaras, 198m2 de construccion en 160m2 de terreno, precio de lanzamiento $3,890,000 (precio de lista $4,150,000)
MX|rent|19500|MXN|apartment|100|2|Departamento en renta en Coyoacán 100 m² 2 rec. Renta: $19,500. Mantto: $1,800. Depósito: $19,500
MX|rent|8500|MXN|house|-|2|se renta casa chica 2 recamaras 8,500 pesos al mes mas servicios deposito 8,500 pesos
MX|sale|690000|MXN|land|200|-|Lotes residenciales en venta 200 m2 $690,000, enganche $69,000 y 60 mensualidades de $10,350
MX|sale|6250000|MXN|house|350|4|Venta casa 4 recámaras Bosques, 350 m2 construidos. Precio 6'250,000. Precio en pesos $6'250,000 MN
MX|rent|28000|MXN|house|-|3|Casa en renta en Casa Blanca, Metepec, 3 recámaras, $28,000 mensuales con mantenimiento incluido
MX|sale|1480000|MXN|apartment|-|2|Depto 2 recámaras en venta $1,480,000. Pago inicial $148,000. Gastos notariales $88,000 aprox.
MX|temporary|2900|MXN|house|-|3|Casa con alberca Tequesquitengo renta por noche $2,900, 3 recámaras, 10 personas, renta temporal
MX|sale|8900000|MXN|commercial|400|-|Local comercial en venta 400 m2 sobre avenida, $8,900,000, rentado en $60,000 mensuales
MX|sale|230000|USD|apartment|68|2|Condo for sale in Playa del Carmen, 2 bedrooms, 68 m2, $230,000 USD, HOA $120 USD monthly
MX|rent|35000|MXN|warehouse|700|-|Bodega industrial en renta de 700 m2 a $50 el m2, $35,000 mensuales
MX|sale|4750000|MXN|house|-|4|Precio: $4,750,000\nTipo: Casa\nOperación: Venta\nRecámaras: 4\nMantenimiento: $2,300
AR|sale|138000|USD|apartment|70|2|Venta. Departamento de 3 ambientes, 2 dormitorios, 70 m2. Precio: USD 138.000.- Expensas: $ 145.000.- ABL: $ 22.000.-
AR|rent|750000|ARS|house|-|3|Alquilo casa 3 dorm, $750 mil por mes, sin expensas, 2 meses de deposito, garantia propietaria
AR|sale|225000|USD|house|180|3|Chalet en venta en Mar del Plata, 3 dormitorios, terreno 10x35, 180 m2 cubiertos. Valor USD 225.000 al contado, USD 240.000 financiado
AR|rent|390000|ARS|apartment|30|-|Monoambiente alquiler. 30 m². Valor mensual $390.000. Costo de ingreso $1.170.000. Expensas $48.000
AR|sale|79900|USD|apartment|38|-|DEPTO en Pozo!! Villa Luro - 38 m² - VENTA - USD 79.900 - Anticipo 40% y saldo en cuotas ajustadas CAC
AR|sale|34000|USD|land|540|-|Terreno 540 m2 Villa Gesell venta USD 34.000 acepto vehículo
AR|temporary|120|USD|house|-|3|Cabaña/casa 3 dormitorios Bariloche alquiler temporal USD 120 x noche mínimo 4 noches, limpieza USD 40
AR|sale|560000|USD|apartment|200|4|Semipiso Recoleta en venta, 4 dormitorios, 200 m2 totales, USD 560.000, expensas $ 780.000, cochera USD 35.000 opcional
AR|rent|1500|USD|office|110|-|Oficina en alquiler 110 m2, USD 1.500 más IVA, exp. $ 210.000 finales
AR|sale|185000|USD|house|-|-|Casa PB y PA en venta Villa Adelina, 4 amb. Precio USD 185.000. Ultimo precio! Antes 199.000
AR|sale|95000|USD|-|-|-|Fondo Av. Rivadavia 6500. Venta. USD 95.000. A reciclar. Renta estimada USD 450
AR|rent|1000000|ARS|house|-|4|Casa en alquiler Villa Belgrano 4 dormitorios $1 millón mensual
AR|sale|147000|USD|ph|-|3|PH al fondo por pasillo, 3 dorm. S/exp. Venta U$S147.000
AR|sale|280000|USD|warehouse|900|-|Galpón en venta 900 m2 cubiertos Villa Soldati USD 280.000 (alquilado hasta 2027 en $ 3.500.000)
ES|sale|238000|EUR|apartment|79|2|Piso en venta Calle Mayor 14, 3º B. 79 m² construidos, 68 m² útiles, 2 hab., 238.000 €, 3.013 €/m²
ES|rent|1050|EUR|apartment|70|2|ALQUILER 1.050 €/MES PISO 2 HABITACIONES 70 M2 SE PIDEN 2 NÓMINAS, SEGURO IMPAGO 350 €/AÑO
ES|sale|690000|EUR|house|260|4|Villa independiente en venta en Jávea. 4 dormitorios. 260 m² construidos. Piscina 32 m². 690.000 €
ES|sale|125000|EUR|commercial|90|-|Oportunidad: local comercial en rentabilidad, en venta 125.000 €, 90 m², alquilado por 750 €/mes
ES|rent|1400|EUR|apartment|-|3|Piso alquiler larga temporada, 3 dormitorios, 1.400 euros mes, incluida comunidad
ES|sale|315000|EUR|apartment|88|3|315.000€ | 3 habs | 2 baños | 88 m² | Piso en venta | Ref. 20458 | IBI 412€ | Com. 85€
ES|sale|72000|EUR|house|110|3|Se vende casa en pueblo, 110 m², 3 dormitorios, 72 mil euros. Reforma estimada en 40 mil euros
ES|sale|199000|EUR|apartment|-|2|Obra nueva: pisos en venta de 2 dormitorios desde 199.000 € hasta 285.000 € + IVA
ES|rent|600|EUR|office|35|-|Despacho / oficina en alquiler, 35 m², 600 €/mes gastos incluidos
ES|temporary|130|EUR|apartment|-|2|Alquiler por días apartamento 2 dormitorios frente al mar, 130 €/noche en agosto, vacacional
BR|sale|415000|BRL|apartment|63|2|Apartamento à venda, 63 m², 2 dormitórios, 1 vaga\nPreço: R$ 415.000\nCond.: R$ 540\nIPTU: R$ 88\nR$ 6.587/m²
BR|rent|2750|BRL|apartment|70|3|Alugo apartamento 3 quartos 70 m2 por R$ 2.750 mensais (condomínio e IPTU inclusos)
BR|sale|1390000|BRL|house|240|3|Casa em condomínio à venda, 3 suítes, 3 quartos, 240 m² de área construída, terreno 420 m², R$ 1.390.000, taxa condominial R$ 870
BR|sale|270000|BRL|apartment|50|2|Apto venda R$ 270 mil, 50m², 2 quartos, financiamento Caixa entrada R$ 54 mil parcelas R$ 1.950
BR|rent|4900|BRL|house|-|4|Casa para locação 4 dormitórios Vila Madalena R$ 4.900,00 /mês, seguro incêndio R$ 65/mês
BR|sale|150000|BRL|land|1000|-|Lote 1.000 m² à venda em condomínio de chácaras, R$ 150.000 à vista ou R$ 180.000 em 36x
BR|temporary|600|BRL|house|-|3|Casa na praia para temporada 3 quartos, R$ 600 a diária, pacote réveillon R$ 9.000
BR|rent|1350|BRL|apartment|38|1|Studio 38 m², 1 quarto, aluguel mensal R$ 1.350, total com encargos R$ 1.890
BR|sale|530000|BRL|commercial|75|-|Loja à venda 75 m², R$ 530.000, ponto comercial alugado por R$ 3.200/mês
BR|sale|2850000|BRL|apartment|210|4|Apartamento alto padrão, 4 suítes, 4 quartos, 210 m² privativos. À venda. Era R$ 3.000.000, agora R$ 2.850.000
UAE|sale|1080000|AED|apartment|73.39|1|1BR | 790 sqft | Apartment for sale | Net to seller AED 1,080,000 | Mortgage AED 4,900/month est.
UAE|rent|-|-|apartment|-|1|Apartment for rent 1BR, AED 7,900 x 12 cheques? No, AED 88,000 yearly in 4 cheques
UAE|sale|3650000|AED|house|232.26|3|Semi-detached villa for sale, 3 beds, 2,500 sq ft built up, 3,100 sq ft plot. Asking price: 3,650,000 AED
UAE|rent|16500|AED|house|-|4|House for rent monthly, 4 bedrooms, AED 16,500 / month, DEWA excluded, deposit AED 10,000
UAE|sale|760000|AED|apartment|42.36|-|Studio apartment for sale 456 sqft AED 760K ROI 8%
UAE|sale|1990000|AED|apartment|-|2|2BHK flat for sale, Dhs 1.99 million, chiller free, maintenance Dhs 16,200 a year
UAE|rent|-|-|house|-|5|Villa in Mirdif to let 5BR 210,000 AED/yr, 1 month free
UAE|sale|22000000|AED|land|929.03|-|Residential plot for sale, 10,000 sq ft, AED 22,000,000
UAE|temporary|2800|AED|apartment|-|1|Vacation rental 1 bedroom apartment: AED 2,800 per week
UAE|sale|1625000|AED|apartment|102.19|2|Selling at a loss! 2 bed apartment for sale, 1,100 sq ft, OP AED 1,700,000, SP AED 1,625,000
UK|sale|310000|GBP|house|80.83|2|2 bed end terrace house for sale, 870 sq ft, £310,000, EPC C, council tax £1,780 pa
UK|rent|1500|GBP|apartment|-|2|Flat share or couple: 2 bed flat to rent, £1,500 pcm / £346 pw, 5 week deposit £1,730
UK|sale|475000|GBP|apartment|60.39|2|Two double bedrooms, 2 bed apartment for sale, 650 sq ft, £475,000 leasehold, service charge £2,900 p.a., ground rent peppercorn
UK|rent|3100|GBP|house|-|4|Family house to let, 4 bed, garden. Rent: £3,100 monthly. Deposit: £3,576. Holding: £715
UK|sale|99950|GBP|apartment|-|1|£99,950 for this 1 bed retirement flat for sale, service charge £3,900/yr
UK|sale|2750000|GBP|house|371.61|6|Grade II listed house for sale, 6 bedrooms, 4,000 sq ft. POA? Guide £2,750,000
UK|rent|-|-|apartment|-|1|Student flat to rent 1 bed £189 pppw
UK|sale|180000|GBP|house|-|3|3 bed terraced house for sale, starting bid £180,000, rental income £950 pcm potential
UK|rent|2000|GBP|commercial|74.32|-|Commercial unit to let 800 sq ft £2,000 per month, rates £450 per month
AR|sale|61000|USD|apartment|36|1|Hermoso departamento a pasos de Plaza Villa Urquiza! 1 dormitorio, 36 m2 cub + 3 m2 balcon. En venta USD 61.000. Exp 55.000 pesos
ES|sale|540000|EUR|house|210|4|Casa adosada en venta Villaviciosa de Odón, 4 hab, 210 m2, garaje 2 coches, 540.000€, comunidad 95€ mes
US|sale|332500|USD|house|-|3|HOME FOR SALE BY OWNER - 3 BEDROOM - $332,500 - CALL 555-0142 - NO AGENTS PLEASE - TAXES $2,850
MX|sale|2650000|MXN|house|-|3|Mi casa es tu casa: vendo casa 3 recámaras, $2,650,000, a 5 min de Plaza Las Villas
BR|sale|875000|BRL|house|160|3|Vende-se casa nova, 3 quartos, 160 m², valor 875.000 reais, documentação R$ 35.000 por conta do comprador
UK|rent|1275|GBP|apartment|-|1|1 bed flat to rent from £1,275 to £1,400 pcm
UAE|sale|4100000|AED|apartment|185.81|3|Penthouse for sale 3BR 2,000 sqft. From AED 4.1M to AED 5.3M
US|rent|1825|USD|apartment|-|2|Apartment for rent, 2 bd. $1,825 - 2,100/mo. Amenity fee $350/yr
AR|rent|570000|ARS|apartment|-|2|Alquiler departamento 2 dormitorios. De $ 620.000 a $ 570.000 por mes! Expensas $ 102.000
MX|sale|5100000|MXN|house|-|3|Casa en venta 3 recámaras. Antes: $5,400,000. Hoy: $5,100,000
ES|sale|365000|EUR|apartment|94|3|Tu nuevo hogar en Villa Rosa: piso de 94 m² y 3 dormitorios, en venta por 365.000 €, plaza de garaje incluida (valor 20.000 €)`,
  'batch 4': String.raw`AR|sale|118000|USD|apartment|64|2|Che, tengo un depto de 2 dormitorios en Almagro para vender, son 64 metros y piden 118 mil dólares, expensas 110 mil pesos. Lo publico en venta
AR|sale|270000|USD|house|190|4|Propiedad: Casa\nOperación: Venta\nPrecio: USD 270.000\nDormitorios: 4\nSup. cubierta: 190 m2\nSup. terreno: 400 m2\nExpensas: No tiene
AR|rent|880000|ARS|apartment|80|3|Propiedad: Departamento\nOperación: Alquiler\nPrecio: $ 880.000\nExpensas: $ 190.000\nDormitorios: 3\nSup. total: 80 m2
AR|sale|94500|USD|apartment|-|-|Semipiso al contrafrente? No, monoambiente. En venta por USD 94.500 (antes publicado a USD 99.000)
AR|rent|1300|USD|house|-|3|Casa en alquiler barrio cerrado 3 dormitorios, valor alquiler: USD 1.300, valor expensas: ARS 390.000
AR|sale|52000|USD|land|720|-|VENDO TERRENO 720M2 VILLA RUMIPAL A 3 CUADRAS DEL LAGO 52000 USD ESCRITURA INMEDIATA
AR|sale|199000|USD|commercial|130|-|Local a la calle en venta, 130 m² en PB más 60 m² de sótano. USD 199.000. Alquilado en $ 1.100.000 mensuales
AR|sale|168000|USD|ph|98|3|PH 4 ambientes en venta con 3 dormitorios. Cubiertos 98 m². Patio 25 m². Terraza 40 m². Precio de venta USD 168.000
AR|rent|410000|ARS|apartment|35|-|Alquilo monoambiente 35m2 $410.000 final con expensas incluidas, depósito $410.000
AR|sale|1850000|USD|-|1500|-|Edificio en venta 1.500 m² cubiertos, renta mensual USD 9.000, precio USD 1.850.000
AR|temporary|70|USD|apartment|-|1|Depto 1 dormitorio, alquiler temporario, USD 70 por día / USD 420 por semana / USD 1.400 por mes
AR|sale|77000|USD|apartment|39|-|USD 77.000 VENTA DEPTO 2 AMB 39 M2 VILLA PUEYRREDON EXPENSAS $ 62.300
AR|rent|2500|USD|house|400|5|Alquiler casa Nordelta 5 dorm 400 m2 USD 2.500 + exp USD 600
AR|sale|330000|USD|house|-|4|Casa en venta en Barrio Los Alamos 4 dorm. Precio USD 330 mil o USD 345 mil con muebles
AR|sale|129000|USD|office|60|-|OFICINA EN VENTA. 60 m2. Valor m2 USD 2.150. Valor total USD 129.000
MX|sale|3100000|MXN|house|140|3|Hola buen día, vendo mi casa de 3 recámaras, son 140 metros de construcción, pido $3,100,000 negociable, solo trato directo
MX|rent|17000|MXN|apartment|78|2|Propiedad: Departamento\nOperación: Renta\nPrecio: $17,000 MXN\nMantenimiento: $1,650 MXN\nRecámaras: 2\nConstrucción: 78 m²
MX|sale|4950000|MXN|house|240|4|Propiedad: Casa\nOperación: Venta\nPrecio: MXN 4,950,000\nRecámaras: 4\nTerreno: 200 m²\nConstrucción: 240 m²
MX|sale|760000|MXN|apartment|52|2|Depa infonavit en venta 2 recs 52m2, traspaso no, $760,000 pesos, adeudo de predial $3,400
MX|rent|11500|MXN|apartment|-|1|Loft en renta 1 recámara $11,500/mes. Luz y gas aparte aprox $600
MX|sale|350000|USD|land|1200|-|Terreno frente al mar en venta, 1,200 m2, US$350,000, a 40 min de Villa Escondida
MX|sale|9200000|MXN|house|480|4|Casa en venta. Precio original $9,900,000. Precio final $9,200,000. 4 recámaras, 480 m² de construcción
MX|rent|75000|MXN|commercial|260|-|Local en renta plaza comercial 260 m2, renta $75,000 mensuales, guante $200,000
MX|sale|2380000|MXN|apartment|83|2|Departamento en venta, 83 m2, 2 rec. $2.38 millones. Hipoteca aprox. $21,000 mensuales
MX|sale|5250000|MXN|house|-|3|En venta casa Lomas, 3 rec + estudio. $5.25M MXN. Mantenimiento 2,100 pesos
MX|temporary|950|MXN|apartment|-|1|Departamento 1 recámara por día $950, por semana $5,500, renta temporal amueblado
MX|rent|1450|USD|house|-|3|House for rent in Ajijic, 3 bedrooms, $1,450 USD monthly, gardener $60 USD monthly included
MX|sale|1250000|MXN|house|90|2|Casa sola 2 recámaras 90 m2 const. Venta $1,250,000 o cambio por terreno valor $600,000
US|sale|579000|USD|house|213.68|4|Type: Single Family Home\nStatus: For Sale\nPrice: $579,000\nBeds: 4\nBaths: 2.5\nSqft: 2,300 sq ft\nHOA fee: $62 monthly\nTax: $5,900
US|rent|2895|USD|house|176.52|3|Type: House\nStatus: For Rent\nRent: $2,895\nDeposit: $2,895\nBeds: 3\nSize: 1,900 sqft
US|sale|249000|USD|apartment|74.32|1|1-bed condo, 800 sqft, for sale at $249,000. HOA $389 covers water. Investors: rents for $1,600-$1,700.
US|sale|1875000|USD|house|390.19|5|Stunning! Five... I mean 5 bedrooms, 4,200 sq ft house for sale, list price $1,875,000, annual taxes $24,300
US|rent|850|USD|apartment|-|-|Efficiency apartment for rent $850 per month all utilities paid $300 deposit
US|sale|159000|USD|house|-|2|Fixer upper house for sale: 2 bed, ARV $290,000, asking $159,000 cash
US|sale|68000|USD|land|-|-|Land for sale - 1 acre - $68,000 - power at street
US|rent|1975|USD|apartment|92.9|2|2BR/2BA 1,000sf apt for rent $1,975/mo; 13-month lease = 1 month free ($1,823 net effective)
US|sale|440000|USD|house|-|3|Townhouse for sale, 3 beds, offers due Monday! $440,000 list, $5,000 buyer credit, home warranty $600
US|temporary|325|USD|house|-|3|3 bedroom house, vacation rental. Nightly rate from $325. Pet fee $75. Sleeps 8
US|sale|2100000|USD|apartment|185.81|3|3 bed / 3 bath / 2,000 sf condo for sale. $2.1M. Monthlies: common charges $2,200, taxes $1,700
US|rent|5200|USD|commercial|232.26|-|Retail/commercial for lease 2,500 sf | $5,200/mo + NNN $1,100/mo
US|sale|315000|USD|house|-|3|Mi casa for sale! 3 bed house $315,000 owner financing 10% down $31,500
ES|sale|224000|EUR|apartment|86|3|Tipo: Piso\nOperación: Venta\nPrecio: 224.000 €\nSuperficie: 86 m²\nHabitaciones: 3\nGastos comunidad: 55 €
ES|rent|875|EUR|apartment|58|1|Tipo: Apartamento\nOperación: Alquiler\nPrecio: 875 €\nFianza: 1.750 €\nSuperficie: 58 m²\nHabitaciones: 1
ES|sale|1290000|EUR|house|420|6|Villa de lujo en venta en Altea, 6 dormitorios, 420 m² construidos en parcela de 1.200 m². Precio 1.290.000 euros
ES|sale|167000|EUR|apartment|71|2|Vendo mi piso, sin comisiones, 71 metros construidos, 2 habitaciones, 167.000 euros, derrama pagada de 3.200 euros
ES|rent|1600|EUR|house|150|4|Chalet en alquiler, 4 dormitorios, 150 m², 1.600 €/mes, jardinero 60 €/mes, fianza dos meses
ES|sale|32000|EUR|-|14|-|Plaza de parking en venta, 14 m², 32.000 €, comunidad 12 €/mes
ES|sale|498000|EUR|apartment|120|4|Piso 4 hab en venta zona Casa de Campo, 120 m², 498.000 €, 4.150 €/m²
ES|temporary|1200|EUR|house|-|4|Casa 4 habitaciones, alquiler vacacional: 1.200 €/semana en julio, 200 € de limpieza
ES|sale|85000|EUR|commercial|60|-|Se vende local comercial 60 m² por 85.000 € o se alquila por 450 €/mes
ES|rent|1150|EUR|apartment|-|2|Alquiler: piso 2 habitaciones, antes 1.250 €, ahora 1.150 € al mes
ES|sale|410000|EUR|house|175|4|Pareado en venta, casa de 4 habitaciones, 175 m² útiles, terraza 20 m², jardín 80 m², 410.000 €
BR|sale|368000|BRL|apartment|57|2|Tipo: Apartamento\nFinalidade: Venda\nValor: R$ 368.000\nCondomínio: R$ 410\nIPTU: R$ 72\nÁrea útil: 57 m²\nQuartos: 2
BR|rent|2100|BRL|house|100|3|Tipo: Casa\nFinalidade: Aluguel\nValor: R$ 2.100\nIPTU: R$ 110\nÁrea: 100 m²\nQuartos: 3
BR|sale|1650000|BRL|house|310|4|Oi! vendo minha casa em Atibaia, 4 quartos, 310 metros de construção, terreno de 1.000 metros, R$ 1.650.000 aceito proposta
BR|sale|229000|BRL|apartment|48|2|Apartamento 2 quartos 48m² à venda: avaliação R$ 250.000, venda R$ 229.000
BR|rent|3800|BRL|apartment|92|3|Alugo apto 3 quartos, 92 m². Aluguel R$ 3.800, condomínio R$ 1.150, IPTU R$ 240. Pacote R$ 5.190
BR|sale|120000|BRL|commercial|28|-|Vaga? Não, box comercial 28 m² à venda R$ 120.000
BR|sale|690000|BRL|house|145|3|Casa à venda com 3 dormitórios, 145 m² por R$ 690.000 - Jardim Casa Branca
BR|rent|1100|BRL|-|-|-|Quarto para alugar em república, R$ 1.100 por mês contas inclusas
BR|temporary|250|BRL|apartment|-|1|Apartamento 1 quarto para temporada, a partir de R$ 250/noite, R$ 3.900/mês baixa estação
BR|sale|3400000|BRL|commercial|500|-|Prédio comercial à venda, 500 m², R$ 3,4 milhões, renda atual R$ 21.000/mês
BR|sale|545000|BRL|apartment|76|3|Venda apartamento 3 dorms 76m² R$545mil cond.R$690 iptu R$130
UAE|sale|1880000|AED|apartment|107.12|2|Type: Apartment\nPurpose: For Sale\nPrice: AED 1,880,000\nBeds: 2\nArea: 1,153 sqft\nService charge: AED 21,000
UAE|rent|-|-|apartment|80.83|1|Type: Apartment\nPurpose: For Rent\nPrice: AED 92,000 Yearly\nBeds: 1\nArea: 870 sqft
UAE|sale|6200000|AED|house|362.32|5|5BR villa for sale, vacant on transfer, BUA 3,900 sqft, plot 5,000 sqft, 6.2M AED, agent fee 2% + VAT
UAE|rent|7200|AED|apartment|-|-|All inclusive studio apartment for rent, 7,200 AED/month, no deposit, DEWA cap AED 500
UAE|sale|1350000|AED|apartment|-|1|1 bed apartment resale for sale: original price 1,120,000, premium, selling 1,350,000 AED all in
UAE|rent|-|-|commercial|74.32|-|Retail shop, commercial for rent 800 sqft AED 210,000 p.a.
UAE|sale|2650000|AED|house|-|3|3 bed townhouse for sale, handover Q2 2027, 60/40, AED 2,650,000, 5% DP AED 132,500
UK|sale|289950|GBP|house|-|3|Property type: Terraced house\nFor sale\nPrice: £289,950\nBedrooms: 3\nTenure: Freehold\nCouncil tax: £1,650 a year
UK|rent|1425|GBP|apartment|-|2|Property type: Flat\nTo rent\nRent: £1,425 pcm\nBedrooms: 2\nDeposit: £1,644\nHolding deposit: £328
UK|sale|525000|GBP|apartment|74.32|2|2 bed flat for sale, 800 sq ft / 74 sq m. OIEO £525,000. Share of freehold. SC £1,900 pa
UK|sale|1100000|GBP|house|-|4|4 bedroom detached house for sale, price on application? No - £1,100,000. Annexe rented £700 pcm
UK|rent|-|-|house|-|5|5 bed student house to let, £125 per person per week, bills £15 pppw
UK|sale|375000|GBP|house|-|3|Was £399,950. House, 3 bed, for sale, now £375,000. Similar homes sold £410,000
UK|rent|1800|GBP|house|-|3|3 bed house to let - £1,800 per month - parking space £80 per month extra
UK|sale|140000|GBP|apartment|-|1|40% shared ownership apartment for sale 1 bed £140,000, rent on remaining share £390 pcm
UK|temporary|110|GBP|house|-|2|Holiday let cottage 2 bed £110 per night, min 3 nights, £600 per week
UK|sale|650000|GBP|house|139.35|4|4 bed house for sale 1,500 sq ft £650,000 £433/sq ft
AR|sale|105000|USD|apartment|50|-|Venta depto 50m2 Villa Ortúzar | Precio: Dólares 105.000 | Expensas: Pesos 88.000
MX|sale|2200000|MXN|house|-|3|Casa 3 recámaras en venta $2'200,000.00 trato directo sin intermediarios
US|rent|1550|USD|apartment|-|1|1 bedroom apartment, rent $1,550 (reg. $1,650), $50 app fee, parking $40
ES|sale|278000|EUR|apartment|-|2|278.000 euros piso en venta, 2 dormitorios, cuota hipoteca 980 euros
BR|sale|499000|BRL|apartment|70|2|De: R$ 530.000\nPor: R$ 499.000\nApartamento à venda 70 m² 2 quartos
AR|rent|690000|ARS|apartment|-|2|Precio anterior $ 750.000\nPrecio $ 690.000\nAlquiler departamento 2 dormitorios
UAE|sale|1500000|AED|apartment|92.9|1|1 bedroom apartment for sale from 1.5M to 1.8M AED, 1,000 sqft
MX|rent|25000|MXN|house|-|4|Rento casa 4 recámaras, $25,000 a $28,000 mensuales, un mes de renta y uno de depósito
US|sale|499000|USD|house|-|4|New homes for sale: 4 bed homes from the $499,000s
UK|sale|230000|GBP|land|-|-|Land for sale with barn, 3.5 acres, offers around £230,000
AR|sale|145000|USD|warehouse|350|-|Galpón Villa Martelli venta 350 m2, USD 145.000, alquiler alternativo USD 900
ES|rent|720|EUR|office|45|-|Oficina en alquiler 45 m² 720 €/mes, IBI y comunidad incluidos, suministros aprox 90 €
BR|sale|815000|BRL|apartment|105|3|Apartamento térreo 3 quartos 105 m² + 40 m² de quintal, à venda por 815 mil reais
US|sale|389900|USD|house|-|3|3 bedroom ranch home for sale, $389,900. Sellers purchased solar panels ($32,000) paid off`,
  'batch 5': String.raw`AR|sale|113000|USD|apartment|58|2|VENTA | Depto 3 amb | 2 dormitorios | Parque Chacabuco | 58m² cub. | USD 113.000 | Exp. $132.000
AR|rent|560000|ARS|apartment|44|1|ALQUILER | Depto 2 amb | 1 dormitorio | Villa Santa Rita | 44m² | $560.000 | Exp. $71.000 | 3 cuotas de comisión
AR|sale|435000|USD|house|275|5|En Villa Allende Golf vendemos esta casa de 5 dormitorios: 275 m² cubiertos, 1.100 m² de lote, USD 435.000. En venta exclusiva.
AR|sale|66000|USD|apartment|29|-|Inversión: monoambiente 29 m² totales con renta, inquilino paga $ 310.000, venta en USD 66.000
AR|sale|27500|USD|land|400|-|Lote 400 m² en venta. Contado USD 27.500. Financiado: anticipo USD 12.000 + 24 cuotas USD 790
AR|rent|1450000|ARS|house|160|3|Casa 3 dormitorios 160 m² en alquiler. Mes: $1.450.000. Jardinero y pileta: $ 85.000. Depósito en USD 1.200
AR|sale|208000|USD|apartment|92|3|Piso alto, depto 3 dormitorios 92 m2, vista abierta, venta USD 208.000, cochera cubierta incluida, expensas ARS 215.000
AR|sale|-|-|apartment|-|2|Emprendimiento Torres del Sol: deptos de 2 dormitorios en venta. Cuotas desde USD 450
AR|temporary|180|USD|house|-|4|Casa en Pinamar 4 dormitorios. Alquiler temporario enero. USD 180 diarios. Garantía USD 500
AR|sale|74900|USD|apartment|40|1|Bajó de precio! USD 74.900 (era USD 79.900). Departamento en venta, 1 dormitorio, 40 m²
AR|rent|800|USD|commercial|55|-|Alquiler local comercial 55 m² en Villa Ballester, U$S 800 mensuales, llave USD 5.000
AR|sale|390000|USD|house|300|-|Casa a refaccionar, venta por valor de tierra: 300 m² cubiertos sobre 800 m² de terreno, U$S 390.000
AR|sale|122000|USD|ph|75|2|Se vende PH reciclado 2 dorm, sin expensas, 75 m² + terraza 30 m². Precio: 122.000 dólares
AR|sale|159000|USD|office|85|-|Se vende oficina 85 m² c/cochera. Precio USD 159.000. Renta anual 6%
MX|sale|3675000|MXN|house|172|3|VENTA | Casa | 3 rec | 2.5 baños | 172 m² construcción | 140 m² terreno | $3,675,000 | Mtto. $900
MX|rent|13200|MXN|apartment|66|2|RENTA | Depto | 2 rec | 66 m² | $13,200 | incluye mantenimiento y agua
MX|sale|1120000|MXN|house|64|2|Casa en venta en Villas de Pachuca, 2 recámaras, 64 m² de construcción, crédito Fovissste, valor de venta $1,120,000, valor avalúo $1,180,000
MX|sale|2050000|MXN|apartment|70|2|Preventa departamentos 2 recámaras 70 m². Precio desde $2,050,000. Aparta con $25,000. Entrega 2027
MX|rent|48000|MXN|house|380|4|Residencia en renta, casa de 4 recámaras, 380 m² construidos, $48,000 mensuales. Mantenimiento de $4,200 aparte. Dos meses de depósito: $96,000
MX|sale|560000|USD|apartment|142|3|3 bedroom condo for sale, 142 m² ocean view, 560,000 USD, monthly dues 6,500 MXN
MX|sale|1750000|MXN|commercial|45|-|Se vende local comercial 45 m² en plaza, $1,750,000 más IVA, rendimiento mensual $12,000
MX|temporary|3500|MXN|house|-|4|Quinta/casa 4 recámaras, renta por día $3,500 entre semana, renta temporal, limpieza $500
MX|sale|430000|MXN|land|160|-|Terreno 8x20 = 160 m² en venta $430,000 de contado o $490,000 a crédito
MX|sale|6990000|MXN|house|290|4|¡Se vende! Casa 4 recámaras, 290 m² de construcción, pasó de $7,500,000 a $6,990,000
MX|rent|9500|MXN|office|32|-|Oficina en renta 32 m², todo incluido, $9,500 mensuales + IVA, café gratis
MX|sale|2875000|MXN|apartment|88|2|Precio de venta $2,875,000\nCuota mensual $2,100\nDepartamento 88 m²\n2 recámaras
MX|rent|700|USD|apartment|-|1|1 bedroom apartment for rent in Merida, USD 700 per month, electricity about USD 40
MX|sale|15800000|MXN|warehouse|1450|-|Nave industrial / bodega en venta 1,450 m², $15.8 millones, IVA solo sobre construcción
US|sale|719000|USD|house|227.61|4|FOR SALE | 4BD 3BA house | 2,450 sqft | $719,000 | HOA $95/mo | Taxes $8,214
US|rent|2475|USD|apartment|97.55|2|FOR RENT | 2BD 2BA apartment | 1,050 sqft | $2,475/mo | Deposit $1,000 | Avail 8/1
US|sale|334900|USD|house|-|3|Seller says bring offers. House for sale, three... 3 bedrooms. Was listed at $349,900, new price $334,900.
US|sale|1199000|USD|house|315.87|5|Price $1,199,000 | $353 per sq ft | 3,400 sq ft | 5 bed house for sale | 0.33 acres
US|rent|1525|USD|house|-|2|2 bed duplex house for rent, $1,525 monthly rent, $1,525 deposit, renters insurance about $15/mo
US|sale|214000|USD|apartment|63.17|1|Condo for sale by the lake: 1 bed 680 sqft $214,000; slip rental $900/yr; HOA $275
US|sale|128500|USD|house|-|3|Mobile home for sale 3 bed in Flat Creek, $128,500 or $1,150/mo with approved credit
US|temporary|210|USD|apartment|-|1|Short term rental, 1 bedroom loft downtown, $210 a night plus $80 cleaning
US|sale|47500|USD|land|-|-|Lot for sale, corner of House Rd and 5th, $47,500, taxes $210
US|rent|4950|USD|house|241.55|4|Executive home for rent: 4 bedrooms, 2,600 sq ft house, $4,950 per month with lawn care ($150 value)
US|sale|865000|USD|house|204.39|-|Fourplex/house for sale $865,000, 2,200 sq ft, gross rents $6,400/mo, expenses $1,300/mo
US|sale|299000|USD|apartment|-|2|Asking price reduced to $299,000 from $325,000! 2 bed condo for sale
US|rent|1295|USD|apartment|-|1|Apartments for rent: 1 bed $1,295 - $1,450. Pet deposit $300, pet rent $35
US|sale|950000|USD|commercial|464.52|-|Commercial building for sale, 5,000 sf, $950,000, NOI $66,500, cap 7%
ES|sale|252000|EUR|apartment|84|3|VENTA | Piso | 84 m² | 3 hab | 252.000 € | Comunidad: 60 €/mes | IBI: 380 €/año
ES|rent|990|EUR|apartment|62|2|ALQUILER | Piso | 62 m² | 2 hab | 990 €/mes | Fianza: 990 € | Honorarios: 0 €
ES|sale|735000|EUR|house|310|5|Casa señorial en venta en Villanueva, 5 dormitorios, 310 m² construidos, 1.500 m² de parcela, 735.000 €
ES|sale|143000|EUR|apartment|55|1|En venta apartamento de 1 dormitorio, 55 m², 143.000 €. Alquilado actualmente por 620 €/mes. Rentabilidad 5,2%
ES|sale|61000|EUR|land|2500|-|Se vende terreno rústico de 2.500 m², 61.000 €, agua y luz
ES|rent|2750|EUR|house|220|4|Casa en alquiler 4 dormitorios 220 m². Precio 2.750 € mensuales. Se requiere aval de 6 meses (16.500 €)
ES|sale|389000|EUR|apartment|96|2|Rebaja de 26.000 €: ático en venta 2 dormitorios 96 m² ahora 389.000 €
ES|temporary|85|EUR|apartment|-|1|Apartamento 1 dormitorio, alquiler vacacional, desde 85 €/noche temporada baja, 140 €/noche temporada alta
ES|sale|174500|EUR|apartment|69|3|Bajo en venta, piso de 3 dormitorios y 69 m². 174.500 € (2.529 €/m²). Trastero 6 m² incluido
ES|rent|1800|EUR|commercial|140|-|Se alquila local comercial de 140 m². Renta 1.800 € al mes. Fianza 3.600 €. Tasa basuras 210 € anuales
ES|sale|920000|EUR|house|350|5|Chalet en venta, 5 hab., 350 m² construidos, 920.000 euros, piso de servicio independiente
ES|sale|205000|EUR|house|115|3|205.000 € casa adosada en venta de 3 dormitorios y 115 m², gastos de compra aprox 22.000 €
BR|sale|438000|BRL|apartment|66|2|VENDA | Apartamento | 66 m² | 2 quartos | R$ 438.000 | Cond. R$ 595 | IPTU R$ 101
BR|rent|1980|BRL|apartment|52|2|ALUGUEL | Apartamento | 52 m² | 2 quartos | R$ 1.980 | Cond. R$ 420 | IPTU R$ 55
BR|sale|1120000|BRL|house|200|4|Casa duplex à venda, 4 quartos, 200 m² construídos, lote 300 m², R$ 1.120.000,00 (avaliada em R$ 1.250.000,00)
BR|sale|315000|BRL|apartment|55|2|Vendo apartamento 2 quartos 55 m². Entrada R$ 65.000 e saldo financiado. Valor R$ 315.000
BR|rent|5400|BRL|house|180|3|Alugo casa 3 quartos 180 m² R$ 5.400 por mês. Seguro fiança ou caução de R$ 16.200
BR|sale|78000|BRL|land|300|-|Terreno 300 m² à venda por R$ 78.000, parcelas de R$ 890 no carnê
BR|temporary|520|BRL|house|-|3|Alugo casa temporada Floripa 3 quartos R$ 520/dia, réveillon R$ 1.800/dia
BR|sale|1980000|BRL|apartment|165|4|Apartamento 4 quartos, 165 m², à venda de R$ 2.150.000 por apenas R$ 1.980.000, cond R$ 2.300
BR|rent|3300|BRL|office|60|-|Escritório para alugar 60 m² R$ 3.300 + condomínio R$ 1.050 + IPTU R$ 310
BR|sale|610000|BRL|house|130|3|Sobrado novo à venda 3 quartos 130 m² R$ 610.000 - ITBI e escritura por conta do comprador (R$ 24.000)
BR|sale|890000|BRL|warehouse|600|-|Galpão à venda, 600 m² de área construída, terreno 900 m², R$ 890.000, locado por R$ 7.500/mês
BR|rent|1650|BRL|apartment|40|1|Aluguel R$ 1.650\nApartamento 1 quarto\n40 m²\nDepósito R$ 3.300\nTaxa de incêndio R$ 19
UAE|sale|1720000|AED|apartment|111.48|2|FOR SALE | 2BR Apartment | 1,200 sqft | AED 1,720,000 | SC AED 17,000
UAE|rent|-|-|apartment|65.03|1|FOR RENT | 1BR Apartment | 700 sqft | AED 78,000/yr | 6 cheques
UAE|rent|9200|AED|apartment|-|1|1BR apartment for rent, monthly AED 9,200, yearly AED 99,000, all bills included
UAE|sale|8400000|AED|house|464.52|5|5 bed villa for sale | BUA: 5,000 sqft | Plot: 7,200 sqft | AED 8.4M | Original price AED 5.1M
UAE|sale|555000|AED|apartment|37.16|-|Studio for sale 400 sqft AED 555,000 rented AED 45,000 p.a. until June
UAE|sale|3300000|AED|house|-|4|4 bedroom townhouse for sale. Paid to developer AED 1,300,000, balance AED 2,000,000. Total price AED 3,300,000
UAE|rent|-|-|office|111.48|-|Office for rent 1,200 sqft, AED 145,000 per annum + VAT, fitted
UAE|temporary|650|AED|apartment|-|2|2 bedroom holiday let apartment, AED 650/night, AED 3,900 weekly, tourism fee AED 15
UAE|sale|2475000|AED|apartment|130.06|2|Best price 2BR apartment for sale AED 2,475,000 (market price AED 2,600,000), 1,400 sqft
UK|sale|365000|GBP|house|92.9|3|FOR SALE | 3 bed terraced house | 1,000 sq ft | £365,000 | Freehold | Council tax £1,890 pa
UK|rent|1375|GBP|apartment|55.74|1|TO LET | 1 bed flat | 600 sq ft | £1,375 pcm | Deposit £1,586
UK|sale|245000|GBP|apartment|-|2|Leasehold flat for sale, 2 beds. £245,000. Annual charges: service £1,480, ground rent £150, insurance £220
UK|sale|1650000|GBP|house|288|5|Substantial house for sale, 5 bedrooms, 3,100 sq ft, guide price of £1,650,000, stamp duty approx £111,750
UK|rent|2850|GBP|house|-|4|4 bedroom house to rent, £2,850 pcm (approx. £657 pw), first month in advance
UK|sale|89000|GBP|house|-|2|Holiday chalet house for sale 2 bed £89,000, site fees £4,200 per year
UK|sale|480000|GBP|house|-|3|3 bedroom house, for sale at £480,000, was £495,000, chain free, new boiler (£3,000)
UK|temporary|145|GBP|house|-|3|Vacation let, 3 bedroom cottage, £145 a night, weekly £875, dog £20
UK|rent|700|GBP|-|-|-|Double room to rent, £700 pcm bills incl, £700 deposit
UK|rent|1450|GBP|commercial|69.68|-|Commercial unit to let, 750 sq ft, £1,450 pcm plus VAT, service charge £95 pcm
AR|sale|96000|USD|apartment|51|2|Dormitorios\n2\nSuperficie\n51 m²\nExpensas\n$ 88.000\nPrecio\nUSD 96.000\nDepartamento en venta
MX|sale|4300000|MXN|house|205|3|Precio\n$4,300,000\nRecámaras\n3\nConstrucción\n205 m²\nTerreno\n180 m²\nCasa en venta
BR|rent|2600|BRL|apartment|73|3|Aluguel\nR$ 2.600\nCondomínio\nR$ 780\nQuartos\n3\nÁrea\n73 m²\nApartamento
UK|sale|315000|GBP|house|-|3|Guide price\n£315,000\nBedrooms\n3\nBathrooms\n1\nTerraced house for sale\nService charge\nNone
US|sale|559000|USD|house|195.1|3|$559,000\nEst. payment\n$3,720/mo\n3\nBeds\n2\nBaths\n2,100 sq ft\nHouse for sale
ES|sale|298000|EUR|apartment|91|3|Precio\n298.000 €\nGastos de comunidad\n72 €\nDormitorios\n3\nSuperficie construida\n91 m²\nPiso en venta
UAE|sale|1950000|AED|apartment|116.13|2|AED\n1,950,000\nBeds\n2\nArea\n1,250 sqft\nApartment for sale
AR|sale|143000|USD|house|-|3|Casa 3 dormitorios en venta por USD 143.000, escucho ofertas desde USD 135.000
MX|sale|3150000|MXN|apartment|-|2|Tu nueva casa: penthouse en venta, 2 recámaras, $3,150,000, roof garden de 40 m²
US|rent|2095|USD|apartment|78.97|2|New lower price! $2,095 (was $2,250). 2 bed apartment for rent, 850 sq ft
BR|sale|262000|BRL|apartment|49|2|Minha casa minha vida! Apartamento 2 quartos 49 m² à venda R$ 262.000, renda a partir de R$ 3.500`,
  'batch 6': String.raw`US|sale|475000|USD|house|190.45|4|$475,000\n4 bds | 3 ba | 2,050 sqft - House for sale\n19 Birch Ln, Dover, NH\nEst. $3,011/mo  Get pre-qualified
US|sale|312000|USD|apartment|88.26|2|Condo for sale\n$312,000\n2 bd | 2 ba | 950 sqft\nEst. payment: $2,240/mo\nHOA: $318/mo\nBuilt in 1999
US|rent|1895|USD|apartment|69.68|1|$1,895/mo\n1 bd | 1 ba | 750 sqft - Apartment for rent\n410 House St #12, Albany, NY
US|rent|1500|USD|apartment|-|1|$1,500 - $1,900 a month | 1 bd - 2 bd apartments for rent | The Villas at Oak Park
US|sale|730000|USD|house|-|4|A place to call home! Colonial house for sale, 4 bedrooms, listed for $730,000. Est. taxes: $11,300
US|sale|268000|USD|house|130.06|3|Make this house your home. 3 bed, 1,400 sqft, for sale at $268,000 with $8,000 toward closing costs
US|sale|1050000|USD|apartment|-|2|Loft for sale in Garden City, 2 BR, $1.05 million, parking space $45,000 additional
US|rent|2700|USD|house|-|3|3 br house for rent, $2,700 monthly or $2,600 with 2-year lease
US|sale|154900|USD|land|-|-|5 acre lot for sale, $154,900 ($30,980/acre)
US|rent|1750|USD|office|92.9|-|Office space for rent, 1,000 sq ft, $1,750/month, CAM $240/month
US|sale|389000|USD|house|-|3|House for sale: 3 bed. Offers over $389,000. Previously $405,000.
US|temporary|175|USD|apartment|-|1|Vacation rental: 1 bedroom condo, $175 per night, $1,050 per week, 2-night minimum
US|sale|645000|USD|house|-|4|📍 200 Condo Way\n💲 $645,000\n4 BR house for sale\nTaxes $7,100 | HOA $0
US|rent|1950|USD|apartment|-|2|Your new home is here: 2 bed apartment for rent. Base rent $1,950, parking $75, trash $25, total monthly $2,050
US|sale|225000|USD|commercial|-|-|Commercial unit for sale, $225,000. Current tenant pays $1,700/month NNN
AR|sale|134000|USD|apartment|62|2|USD 134.000\nExpensas $ 120.000\n62 m² tot.\n3 amb.\n2 dorm.\nDepartamento en venta en Villa Crespo\nCamargo 700
AR|rent|650000|ARS|apartment|47|1|$ 650.000\n+ $ 94.000 expensas\n47 m² tot.\n2 amb.\n1 dorm.\nDepartamento en alquiler en Núñez
AR|sale|245000|USD|house|210|4|Casa en venta en Villa Devoto\nUSD 245.000\n210 m² cub.\n350 m² tot.\n4 dorm.\nSin expensas
AR|sale|89000|USD|ph|60|2|📍 Lascano 3200, Villa del Parque\n💵 USD 89.000\nPH en venta\n60 m²\n2 dormitorios
AR|rent|700|USD|apartment|40|-|Monoambiente en Puerto Madero 40 m² en alquiler USD 700 mensuales, exp $ 160.000, amoblado
AR|sale|58000|USD|land|600|-|Terreno en venta barrio Los Sauces, 600 m², USD 58.000, expensas $ 45.000
AR|sale|310000|USD|house|-|4|El hogar que soñaste. Casa en venta con 4 dormitorios. USD 310.000. Escritura inmediata
AR|sale|120000|USD|apartment|-|2|Tu casa propia hoy! Departamentos 2 dormitorios en venta desde USD 120.000 a USD 165.000
AR|temporary|65000|ARS|apartment|-|1|Alquiler temporario depto 1 dorm $65.000 la noche, $390.000 la semana
AR|sale|175000|USD|apartment|88|3|Precio publicado USD 175.000 | Departamento 3 dorm | venta | 88 m² | exp $ 140.000 | cochera USD 18.000 aparte
AR|rent|540000|ARS|house|-|2|Alquilo casa 2 dorm Villa Elisa $ 540.000, 1 mes adelantado + depósito $ 540.000
AR|sale|730000|USD|commercial|320|-|Local comercial en venta 320 m² USD 730.000 renta 6,5% anual garantizada
AR|sale|99000|USD|apartment|45|-|Depto 2 ambientes 45 m² en venta. USD 99.000 (precio por m2 USD 2.200). Expensas ARS 80.000
AR|rent|1200000|ARS|commercial|90|-|Local comercial en alquiler, 90 m², $ 1.200.000 + IVA por mes
AR|sale|149900|USD|house|120|3|Dúplex casa en venta 3 dormitorios 120 m². De USD 160.000 a USD 149.900
MX|sale|2690000|MXN|house|155|3|MN 2,690,000\nCasa en venta\n3 recámaras\n2 baños\n155 m² construidos\n120 m² lote
MX|rent|14500|MXN|apartment|74|2|MN 14,500 /mes\nDepartamento en renta\n2 recámaras\n74 m²\nMantenimiento MN 1,300
MX|sale|5890000|MXN|house|-|4|Tu nuevo hogar en Villas del Lago! Casa en venta 4 recámaras $5,890,000 pesos
MX|sale|1850000|MXN|apartment|65|2|Departamentos en venta de 65 m², 2 recámaras, desde $1,850,000 hasta $2,400,000, mensualidades desde $15,900
MX|rent|32000|MXN|house|-|3|📍 Paseo de las Villas 210\nCasa en renta\n$32,000 al mes\n3 recámaras
MX|sale|870000|MXN|land|250|-|Terreno en venta 250 m² a $3,480 por m². Total $870,000
MX|rent|18000|MXN|commercial|60|-|Local comercial en renta 60 m² $18,000 + IVA al mes, depósito $36,000
MX|temporary|2200|MXN|apartment|-|2|Depa amueblado renta temporal 2 recámaras $2,200 por noche, $42,000 por mes
MX|sale|7250000|MXN|house|330|3|Casa en venta en Condado de Sayavedra, 3 recámaras, 330 m² de construcción, $7,250,000, predial $9,800
MX|sale|295000|USD|apartment|-|2|Condo for sale Tulum 2 bedrooms $295,000 USD, ROI 9%, rent potential $1,900 USD monthly
MX|rent|9000|MXN|apartment|-|1|Mi depa 1 recámara en renta: $9,000 mensuales, internet $350 incluido
MX|sale|3450000|MXN|house|-|3|Casa 3 recámaras en venta. Precio de oferta: $3,450,000. Precio normal: $3,700,000
ES|sale|189000|EUR|apartment|80|3|189.000 €\nPiso en venta en Calle Alcalá, 210\n80 m²\n3 hab.\nHipoteca 640 €/mes
ES|rent|1250|EUR|apartment|68|2|1.250 €/mes\nPiso en alquiler en Calle Real\n68 m²\n2 hab.\nFianza de 2 meses
ES|sale|450000|EUR|house|240|4|Chalet en venta en Las Rozas 240 m² 4 hab. 450.000 € Bajó 15.000 € (3%)
ES|sale|112000|EUR|apartment|-|2|La casa que buscas: piso en venta 2 hab., 112.000 €, a 5 min de la playa
ES|rent|950|EUR|apartment|-|1|Loft en alquiler 1 habitación 950 € al mes más 50 € de gastos
ES|sale|1750000|EUR|house|500|6|Villa en venta en Marbella, 6 dormitorios, 500 m² construidos, 1.750.000 €. IBI 3.900 €
ES|sale|89900|EUR|land|800|-|Parcela en venta 800 m², 89.900 €, urbanización consolidada
ES|temporary|95|EUR|apartment|-|1|Estudio / apartamento 1 dormitorio alquiler vacacional 95 € por noche, 550 € por semana
ES|rent|3200|EUR|office|250|-|Oficina en alquiler 250 m² 3.200 €/mes (12,80 €/m²)
ES|sale|275000|EUR|apartment|-|3|Piso en venta de 3 habitaciones por 275.000 €. Precio anterior 289.000 €
ES|sale|650000|EUR|house|-|4|Tu hogar en Villanueva de la Cañada. Chalet en venta de 4 dormitorios, 650.000 €, gastos comunidad 120 €
BR|sale|510000|BRL|apartment|74|3|R$ 510.000\nCondomínio R$ 650 IPTU R$ 140\nApartamento à venda com 3 quartos, 74 m²
BR|rent|2900|BRL|apartment|60|2|R$ 2.900/mês\nCond. R$ 700\nApartamento para alugar com 2 quartos, 60 m²
BR|sale|845000|BRL|house|190|3|Realize o sonho da casa própria! Casa à venda, 3 quartos, 190 m², R$ 845.000
BR|sale|340000|BRL|apartment|52|2|Seu novo lar: apto 2 quartos, 52 m², à venda por R$ 340.000, entrada facilitada R$ 34.000
BR|rent|1700|BRL|house|-|2|📍 Rua Casa Forte, 88\nCasa para alugar, 2 quartos\nR$ 1.700 por mês\nCaução R$ 5.100
BR|sale|215000|BRL|land|450|-|Terreno à venda 450 m² R$ 215.000 condomínio R$ 380
BR|temporary|450|BRL|apartment|-|2|Apartamento por temporada, 2 quartos, R$ 450 por noite, R$ 2.800 por semana
BR|sale|1290000|BRL|commercial|210|-|Imóvel comercial à venda, 210 m², R$ 1.290.000, aluguel atual R$ 8.000 por mês
BR|rent|4200|BRL|house|-|3|Casa para alugar em Vila Madalena, 3 quartos, R$ 4.200 a R$ 4.500 por mês
BR|sale|398000|BRL|apartment|-|2|Apartamento à venda, 2 quartos, valor R$ 398.000, valor do condomínio R$ 480
BR|rent|2350|BRL|apartment|-|2|Apartamento 2 quartos para locação. Aluguel: R$ 2.350. Valor total: R$ 3.010
BR|sale|720000|BRL|house|-|3|Sobrado à venda, 3 quartos, por R$ 720.000 (antes R$ 765.000)
UAE|sale|2350000|AED|apartment|125.42|2|AED 2,350,000\nApartment for sale\n2 Beds | 3 Baths | 1,350 sqft\nMarina Gate, Dubai Marina
UAE|rent|-|-|apartment|74.32|1|AED 95,000 Yearly\nApartment for rent\n1 Bed | 2 Baths | 800 sqft\nJLT
UAE|rent|-|-|house|-|4|Villa for rent 4 bedrooms AED 280,000/year, security deposit AED 14,000
UAE|rent|8500|AED|apartment|-|1|1 bedroom apartment for rent AED 8,500 monthly / AED 95,000 yearly
UAE|sale|5400000|AED|house|297.29|4|Your forever home: 4 bed villa for sale, 3,200 sqft, AED 5,400,000, service fee AED 12,000 yearly
UAE|sale|975000|AED|apartment|-|-|Studio apartment for sale AED 975,000, ROI 7%, expected rent AED 65,000 yearly
UAE|temporary|480|AED|apartment|-|1|Short term rental 1 bed apartment AED 480 per night, AED 9,500 per month
UAE|sale|1150000|AED|apartment|-|1|1 bed apartment for sale AED 1,150,000 - AED 1,400,000
UAE|sale|18500000|AED|house|-|6|6 bedroom villa for sale in Emirates Hills. AED 18.5M. Down payment AED 3.7M
UAE|rent|12000|AED|commercial|92.9|-|Commercial shop for rent 1,000 sqft AED 12,000 per month
UK|sale|525000|GBP|house|102.19|3|£525,000\nGuide Price\n3 bed semi-detached house for sale\n1,100 sq ft\nMill House Lane, York
UK|rent|1295|GBP|apartment|-|2|£1,295 pcm\n£299 pw\n2 bed flat to rent\nDeposit £1,494
UK|sale|210000|GBP|apartment|-|1|Welcome home! 1 bed flat for sale, £210,000, service charge £120 pcm, ground rent £250 pa
UK|sale|785000|GBP|house|-|5|5 bedroom house for sale, offers in excess of £785,000, est. mortgage £3,900 pcm
UK|rent|-|-|apartment|-|1|1 bed flat to rent, £310 per week, bills £35 per week
UK|rent|1100|GBP|house|-|2|2 bed cottage to let, £1,100 per month. EPC E. Admin £0. Deposit £1,265
UK|sale|340000|GBP|house|-|3|House for sale, 3 beds. Asking £340,000. Similar house down the road sold for £352,000
UK|temporary|90|GBP|apartment|-|1|Holiday let apartment 1 bed £90 per night
UK|rent|1850|GBP|office|111.48|-|Office to let, 1,200 sq ft, £1,850 pcm + VAT, business rates £520 pcm
UK|sale|120000|GBP|land|-|-|Plot of land for sale, £120,000, planning for 2 houses
UK|sale|600000|GBP|apartment|-|2|2 bed flat for sale in Mansion House, £600,000 - £650,000 guide
AR|sale|155000|USD|apartment|-|2|Vendo departamento 2 dorm, valor USD 155.000 o mejor oferta; ingreso mensual por alquiler $ 700.000
AR|rent|480000|ARS|apartment|-|1|Alquiler depto 1 dormitorio, primer trimestre $ 480.000, expensas $ 65.000
US|sale|299900|USD|house|-|3|3 bed house for sale, $299,900. Similar homes rent for $2,100/mo.
US|rent|2150|USD|house|111.48|3|House for rent $2,150/mo | 3 bd | 2 ba | 1,200 sqft | $1,000 deposit special (normally $2,150)
ES|rent|1100|EUR|apartment|-|2|Se alquila piso 2 habitaciones. 1.100 € al mes. No incluye comunidad (70 €)
MX|rent|21000|MXN|apartment|-|2|Departamento en renta 2 recámaras. Renta mensual $21,000. Renta anual anticipada $240,000
BR|sale|455000|BRL|house|-|3|Casa à venda 3 quartos, R$ 455.000 à vista, entrada R$ 91.000 + 420 parcelas de R$ 3.600`,
  'batch 7': String.raw`US|sale|569900|USD|house|222.97|4|NEW LISTING! 4 bedroom, 3 bath home for sale in Maple Grove. 2,400 sq ft. $569,900. Open Sunday 1-4pm. HOA $55/mo.
US|sale|1395000|USD|house|-|5|Listed at $1.395M, this 5 bed Victorian house for sale features a guest apartment above the garage
US|rent|3300|USD|house|157.94|3|Rental: 3 BR / 2 BA house, 1,700 sf, $3,300/month. Utilities average $210/month. Lawn service $80/month.
US|sale|184500|USD|apartment|65.03|1|1BR/1BA condo for sale. 700 sqft. Asking price: $184,500. Monthly assessment: $402. Annual taxes: $3,120.
US|rent|975|USD|apartment|-|-|Studio apartment for lease, $975/mo, $975 deposit, $45 application fee
US|sale|76500|USD|land|-|-|Wooded lot for sale near Lake Norman, $76,500. HOA $420/yr.
US|sale|2495000|USD|house|501.68|6|6 bedroom estate house for sale | $2,495,000 | 5,400 sqft | 2.3 acres | Est. mortgage $15,900/mo
US|temporary|399|USD|house|-|5|Vacation rental beach house, 5 bedrooms, $399 per night, cleaning $250
US|sale|335000|USD|house|-|3|Sellers motivated: was $359,000, then $345,000, now $335,000. 3 bed house for sale
US|rent|1650|USD|apartment|83.61|2|2 bed 1 bath apartment for rent, 900 sq ft. $1,650 a month includes heat. Renters pay $60 electric.
US|sale|415000|USD|house|-|3|This 3-bed townhouse for sale has it all. Price: $415,000. Zestimate: $421,300. Rent Zestimate: $2,400
US|rent|2250|USD|commercial|92.9|-|Commercial storefront for lease, 1,000 sq ft, $2,250 a month, triple net
US|sale|520000|USD|apartment|-|2|2-bedroom condo for sale, $520,000 (1 parking space deeded, second for $30,000)
AR|sale|119000|USD|apartment|55|2|Excelente departamento en venta de 3 ambientes (2 dormitorios) en Villa Urquiza. 61 m² totales, 55 m² cubiertos. USD 119.000. Expensas: $ 105.000
AR|rent|590000|ARS|apartment|-|1|Dueño alquila departamento 1 dormitorio Palermo $590.000 mas expensas 80 mil, sin comision
AR|sale|495000|USD|house|320|4|Casa en venta en barrio privado. Lote 900 m². Cubierto 320 m². 4 dormitorios. USD 495.000. Expensas $ 380.000
AR|sale|45000|USD|land|1000|-|Lote en venta 1.000 m² en Villa Ventana. USD 45.000 o 12 cuotas de USD 4.100
AR|sale|83000|USD|apartment|-|1|A estrenar! Departamentos de 1 dormitorio en venta: USD 83.000. Con cochera USD 98.000
AR|rent|1800|USD|house|-|4|Alquiler casa 4 dormitorios en country, USD 1.800 por mes, expensas a cargo del propietario
AR|sale|230000|USD|ph|130|3|PH de 130 m² en venta, 3 dormitorios, USD 230.000. No paga expensas. ABL $ 31.000
AR|temporary|55|USD|apartment|-|-|Monoambiente en Recoleta, alquiler temporario, USD 55 la noche, estadía mínima 3 noches
AR|sale|67000|USD|apartment|37|-|Venta departamento monoambiente 37 m², Villa Luro. Valor: USD 67.000. Alquiler estimado $ 350.000
AR|sale|1200000|USD|commercial|700|-|Local comercial en venta, 700 m², USD 1.200.000. Contrato vigente USD 6.500 mensuales
AR|rent|1100|USD|office|75|-|Oficina en alquiler 75 m². Precio: USD 1.100. Expensas: $ 190.000. Cochera: USD 100
AR|sale|172000|USD|house|-|3|Hogar ideal para familia: casa en venta 3 dormitorios, 172.000 dólares, apto crédito
AR|sale|140000|USD|apartment|80|3|Departamento de 3 dormitorios en venta, piso 5, 80 m2. U$S 140.000.-
MX|sale|2199000|MXN|house|128|3|¡Estrena casa! 3 recámaras, 128 m² de construcción, en venta desde $2,199,000. Aparta con $5,000
MX|rent|12500|MXN|apartment|70|2|Se renta departamento en 2do piso, 70 m², 2 recámaras, $12,500 mensuales, no incluye mantenimiento $800
MX|sale|4100000|MXN|apartment|115|3|Departamento en venta en Polanco, 3 recámaras, 115 m², $4,100,000 MXN, cuota de mantenimiento $3,900 MXN
MX|sale|550000|MXN|land|300|-|Terreno en venta de 300 m² en Villa de Álvarez, $550,000
MX|rent|38000|MXN|house|260|4|Casa en renta 4 recámaras, 260 m² de construcción, 300 m² de terreno. $38,000 por mes. Depósito: $38,000
MX|sale|8750000|MXN|house|410|5|Residencia: casa en venta de 5 recámaras. Construcción: 410 m². Terreno: 600 m². Precio: $8,750,000 MXN
MX|temporary|1500|MXN|apartment|-|1|Depa 1 recámara en Puerto Vallarta, renta vacacional, $1,500 por noche, $9,000 por semana
MX|sale|1700000|MXN|commercial|38|-|Local comercial en venta de 38 m². $1,700,000. Actualmente rentado en $11,000 al mes
MX|sale|320000|USD|house|-|3|House for sale in Lake Chapala, 3 bedrooms, US$320,000, maintenance US$90 per month
MX|rent|22500|MXN|office|85|-|Oficina en renta, 85 m². Renta: $22,500 + IVA. Mantenimiento: $4,000
MX|sale|1590000|MXN|apartment|60|2|Depto en venta 2 rec, 60 m2, $1,590,000 a tratar, no agencias, escrituras listas
MX|sale|3300000|MXN|house|-|3|Precio anterior: $3,500,000\nPrecio actual: $3,300,000\nCasa en venta\n3 recámaras
ES|sale|215000|EUR|apartment|82|3|Piso en venta en Villaverde, 82 m², 3 habitaciones, 1 baño. 215.000 €. Gastos de comunidad: 45 €/mes. IBI: 280 €/año
ES|rent|1450|EUR|apartment|90|3|Alquilo piso de 3 habitaciones, 90 m², por 1.450 € al mes. Dos meses de fianza (2.900 €)
ES|sale|980000|EUR|house|380|5|Casa en venta con 5 dormitorios. Superficie construida 380 m². Parcela 1.000 m². Precio 980.000 €
ES|sale|149000|EUR|apartment|-|2|Oportunidad única: piso en venta de 2 dormitorios, 149.000 €, tasado en 170.000 €
ES|rent|650|EUR|apartment|35|-|Estudio en alquiler de 35 m². 650 €/mes. Suministros aparte (unos 70 €/mes)
ES|sale|48000|EUR|land|1500|-|Terreno en venta de 1.500 m², 48.000 € (32 €/m²)
ES|temporary|110|EUR|house|-|3|Casa 3 dormitorios alquiler vacacional 110 € la noche, limpieza 60 €
ES|sale|375000|EUR|house|165|4|Adosado en venta: casa de 4 habitaciones, 165 m², 375.000 € negociables, garaje incluido
ES|rent|900|EUR|commercial|70|-|Local comercial en alquiler 70 m² 900 €/mes, traspaso no incluido
ES|sale|530000|EUR|apartment|130|4|Ático en venta. 130 m² construidos, 110 m² útiles, 50 m² de terraza. 4 habitaciones. 530.000 €
BR|sale|389000|BRL|apartment|64|2|Lindo apartamento à venda, 2 quartos, 64 m², R$ 389.000. Condomínio: R$ 470. IPTU: R$ 890 por ano
BR|rent|1950|BRL|apartment|55|2|Aluga-se apartamento de 2 quartos, 55 m², R$ 1.950 por mês + condomínio de R$ 430
BR|sale|1580000|BRL|house|280|4|Casa à venda no Condomínio Vila Verde, 4 quartos, 280 m², R$ 1.580.000, condomínio R$ 950
BR|sale|165000|BRL|land|360|-|Terreno à venda de 360 m², R$ 165.000, aceita carro até R$ 50.000
BR|rent|3600|BRL|house|150|3|Casa para alugar com 3 quartos, 150 m². Valor do aluguel: R$ 3.600. IPTU: R$ 190. Seguro: R$ 55
BR|temporary|300|BRL|apartment|-|1|Apartamento de 1 quarto para temporada, R$ 300 por dia, limpeza R$ 120
BR|sale|760000|BRL|apartment|96|3|Apartamento à venda: 3 quartos, 96 m², de R$ 799.000 por R$ 760.000
BR|rent|8000|BRL|commercial|200|-|Loja comercial para alugar, 200 m², R$ 8.000 por mês, luvas R$ 40.000
BR|sale|235000|BRL|apartment|-|2|Apartamento à venda com 2 quartos, R$ 235.000, ideal para investir, aluguel em torno de R$ 1.300
BR|sale|1100000|BRL|warehouse|800|-|Galpão à venda de 800 m², R$ 1.100.000
BR|rent|1250|BRL|house|-|2|Alugo casa de 2 quartos, R$ 1.250, sem condomínio, depósito de 2 meses (R$ 2.500)
BR|sale|699000|BRL|house|142|3|Casa nova à venda! 3 quartos, área construída 142 m², terreno 200 m². Valor: R$ 699.000. Parcelas a partir de R$ 4.900
UAE|sale|1650000|AED|apartment|105.91|2|Bright 2 bedroom apartment for sale in JVC. 1,140 sq ft. AED 1,650,000. Service charges AED 14 per sq ft
UAE|rent|-|-|apartment|-|3|3 bedroom apartment for rent in Downtown. AED 260,000 per year. 4 cheques
UAE|sale|7900000|AED|house|418.06|5|5 bedroom villa for sale. BUA 4,500 sq ft. Plot 6,000 sq ft. Price AED 7,900,000. Commission 2%
UAE|rent|10500|AED|apartment|-|2|2 bedroom apartment for rent. AED 10,500 per month. Refundable deposit AED 3,000
UAE|sale|2200000|AED|apartment|-|2|Resale: 2 bed apartment for sale at AED 2,200,000, OP AED 1,850,000
UAE|rent|-|-|commercial|139.35|-|Commercial unit for rent, 1,500 sq ft, AED 180,000 yearly
UAE|sale|4950000|AED|land|557.42|-|Plot for sale, 6,000 sqft, AED 4,950,000 (AED 825 per sqft)
UAE|temporary|550|AED|apartment|-|1|Holiday let: 1 bedroom apartment, AED 550 per night, AED 12,000 monthly
UAE|sale|820000|AED|apartment|39.95|-|Studio apartment for sale | 430 sq ft | AED 820,000 | rented AED 58,000
UAE|sale|3100000|AED|house|-|3|Dream home! 3 bed townhouse for sale, AED 3.1 million, booking AED 155,000
UK|sale|340000|GBP|house|88.26|3|A lovely 3 bedroom semi-detached house for sale. 950 sq ft. £340,000. Council tax band C (£1,820 per year)
UK|rent|1600|GBP|apartment|-|2|2 bedroom flat to rent, £1,600 pcm, deposit £1,846, council tax £140 per month
UK|sale|295000|GBP|apartment|60.39|2|2 bedroom flat for sale, 650 sq ft, £295,000, 125 year lease, service charge £1,700 pa, ground rent £200 pa
UK|sale|1250000|GBP|house|232.26|5|Detached house for sale with 5 bedrooms, 2,500 sq ft, guide price £1,250,000
UK|rent|2200|GBP|house|-|4|4 bed house to let. £2,200 pcm. Students £110 pppw. Deposit £2,538
UK|rent|-|-|apartment|-|-|Studio flat to let, £220 pw, all bills included
UK|sale|165000|GBP|house|-|2|2 bed cottage for sale, £165,000 or nearest offer, potential rental income £800 pcm
UK|temporary|130|GBP|house|-|3|Holiday let cottage, 3 bedrooms, £130 per night, £780 per week
UK|rent|950|GBP|office|37.16|-|Office to rent 400 sq ft, £950 pcm inclusive of rates
UK|sale|450000|GBP|apartment|-|2|2 bed apartment for sale in Bush House, £450,000, parking available by separate negotiation £25,000
UK|sale|85000|GBP|land|-|-|Land for sale 1.2 acres £85,000 overage applies
US|sale|279000|USD|house|-|3|3 bed ranch house for sale, $279,000, home warranty included, roof replaced 2021 ($14,000)
US|rent|1425|USD|apartment|-|1|Apartment for rent, 1 bed, was $1,500, now $1,425/mo, save $75
ES|sale|320000|EUR|apartment|-|3|Bienvenido a casa! Piso en venta, 3 dormitorios, 320.000 €
MX|sale|2450000|MXN|apartment|85|2|La casa de tus sueños: departamento en venta, 85 m², 2 recámaras, $2,450,000
AR|sale|98000|USD|apartment|49|1|📍 Villa Devoto\nDepto en venta 1 dormitorio\n49 m²\nUSD 98.000 - USD 104.000`,
  'batch 8': String.raw`US|sale|439000|USD|house|175.59|3|FOR SALE: 1,890 sq ft ranch house in Elm Grove with 3 bedrooms and 2 baths, $439,000, HOA dues $28 monthly
US|sale|1649000|USD|apartment|134.71|3|3 bedroom, 2 bath condo for sale. 1,450 SF. $1,649,000. Monthly HOA dues $1,240.
US|rent|2895|USD|apartment|102.19|2|2 Beds, 2 Baths, 1,100 Sq. Ft. apartment for rent. $2,895 Per Month. Pet Rent $50 Per Month.
US|rent|1200|USD|house|-|2|For rent: small house, 2 bedrooms. $1200 a month, $1200 deposit, no smoking
US|sale|259000|USD|house|-|3|House for sale. 3 bedrooms. Priced at $259,000. County assessed at $241,300. Last tax bill $2,960.
US|sale|118000|USD|land|-|-|Corner lot for sale - $118,000 - 0.4 acres - near Forest Home Rd
US|temporary|289|USD|house|-|4|4 bedroom cabin house, vacation rental, from $289/night, hot tub, $1,799/week
US|sale|875000|USD|commercial|-|-|Commercial property for sale: $875,000. Gross income $92,000 a year.
US|sale|699500|USD|house|241.55|4|Open house Saturday. House for sale with 4 bedrooms, 2,600 sq ft, for $699,500. Est. monthly payment: $4,480.
US|rent|1845|USD|apartment|-|1|1 bedroom loft for rent from $1,845 a month. Parking $125 a month. Application fee $50.
US|sale|229900|USD|apartment|-|2|2 bedroom condo for sale at Boat House Landing, $229,900, HOA $310 a month
US|rent|2400|USD|office|116.13|-|Office suite for lease, 1,250 sq ft, $2,400 per month plus utilities
AR|sale|136500|USD|apartment|66|2|Vendo departamento 3 ambientes, 2 dormitorios, 66 m2, Villa Ortúzar, USD 136.500, expensas $ 118.000
AR|rent|680000|ARS|apartment|52|2|Alquilo departamento de 2 dormitorios, 52 m2, $ 680.000 mensuales, expensas $ 90.000, ajuste cuatrimestral
AR|sale|420000|USD|house|280|4|Casa en venta en Villa Carlos Paz, 4 dormitorios, 280 m2 cubiertos, terreno de 1.200 m2, USD 420.000
AR|sale|36000|USD|land|450|-|Terreno en venta de 450 m2. USD 36.000. Expensas $ 22.000. Anticipo USD 15.000 y cuotas
AR|rent|950000|ARS|commercial|65|-|Local comercial en alquiler de 65 m2, $ 950.000 por mes, depósito $ 1.900.000
AR|sale|127000|USD|ph|72|2|PH en venta de 2 dormitorios, 72 m2 cubiertos y patio de 20 m2, USD 127.000
AR|temporary|45|USD|apartment|-|1|Departamento 1 dormitorio en alquiler temporario, USD 45 por noche
AR|sale|94000|USD|apartment|-|1|Rebajado! Departamento 1 dormitorio en venta. Antes USD 99.500, ahora USD 94.000
AR|rent|1600|USD|house|-|3|Casa de 3 dormitorios en alquiler, USD 1.600 mensuales, expensas $ 350.000 aparte
AR|sale|188000|USD|office|105|-|Oficina en venta 105 m2, USD 188.000, alquilada en USD 1.050 mensuales
AR|sale|71000|USD|apartment|34|-|Monoambiente en venta, 34 m2, USD 71.000. Ideal renta. Expensas $ 58.000
AR|sale|215000|USD|house|-|3|La casa de tus sueños en Villa Udaondo: 3 dormitorios, en venta, USD 215.000
MX|sale|2320000|MXN|house|132|3|Se vende casa de 3 recámaras, 132 m2 de construcción y 105 m2 de terreno, $2,320,000
MX|rent|15500|MXN|apartment|80|2|Departamento de 2 recámaras en renta, 80 m2, $15,500 al mes, mantenimiento $1,400 al mes
MX|sale|3680000|MXN|apartment|98|2|Departamento en venta, 2 recámaras, 98 m2, precio $3,680,000, cuota de mantenimiento $2,700 mensual
MX|sale|1150000|MXN|land|220|-|Terreno en venta, 220 m2, $1,150,000, fraccionamiento Las Villas
MX|rent|27000|MXN|house|-|3|Casa en renta con 3 recámaras en Villas del Sol, $27,000 por mes, depósito de $27,000
MX|sale|9950000|MXN|house|520|5|Casa en venta con 5 recámaras, 520 m2 construidos, $9,950,000 MXN, acepta permuta de hasta $2,000,000
MX|temporary|1750|MXN|apartment|-|2|Departamento de 2 recámaras, renta vacacional, $1,750 por noche
MX|sale|2600000|MXN|commercial|75|-|Local comercial en venta, 75 m2, $2,600,000, renta actual $18,000 mensuales
MX|sale|410000|USD|apartment|-|3|3 bedroom condo for sale in Puerto Vallarta, $410,000 USD, HOA fees $310 USD per month
MX|rent|16500|MXN|office|55|-|Oficina en renta de 55 m2, $16,500 mensuales más IVA
MX|sale|1890000|MXN|apartment|-|2|Departamentos de 2 recámaras en venta desde $1,890,000, enganche desde $189,000
MX|rent|52000|MXN|warehouse|850|-|Bodega en renta de 850 m2, $52,000 mensuales
ES|sale|234000|EUR|apartment|87|3|Se vende piso de 3 dormitorios en Villalba, 87 m², 234.000 €, comunidad 70 € al mes
ES|rent|1180|EUR|apartment|72|2|Se alquila piso de 2 dormitorios, 72 m², 1.180 € al mes, fianza 2.360 €
ES|sale|565000|EUR|house|255|4|Chalet en venta de 4 dormitorios, 255 m² construidos, parcela de 700 m², 565.000 €
ES|sale|73000|EUR|land|980|-|Terreno urbano en venta de 980 m², 73.000 €
ES|rent|1900|EUR|commercial|120|-|Local comercial en alquiler de 120 m², 1.900 € al mes
ES|temporary|125|EUR|house|-|3|Casa rural de 3 dormitorios, alquiler vacacional, 125 € por noche
ES|sale|298000|EUR|apartment|-|2|Ático de 2 dormitorios en venta por 298.000 €, garaje opcional por 18.000 €
ES|rent|780|EUR|apartment|40|1|Apartamento de 1 dormitorio en alquiler, 40 m², 780 € mensuales, gastos incluidos
ES|sale|159000|EUR|apartment|-|3|Piso de 3 dormitorios en venta. Antes 172.000 €. Ahora 159.000 €
ES|sale|840000|EUR|house|340|5|Casa en venta de 5 dormitorios, 340 m² construidos, 840.000 €, a 200 m de la playa
BR|sale|428000|BRL|apartment|69|2|Vende-se apartamento de 2 quartos, 69 m², R$ 428.000, condomínio de R$ 510
BR|rent|2450|BRL|apartment|63|2|Aluga-se apartamento com 2 quartos, 63 m², R$ 2.450 por mês, condomínio R$ 560 por mês
BR|sale|930000|BRL|house|175|3|Casa à venda com 3 quartos, 175 m² construídos em terreno de 300 m², R$ 930.000
BR|sale|138000|BRL|land|400|-|Terreno à venda com 400 m², R$ 138.000
BR|rent|3100|BRL|house|-|3|Casa com 3 quartos para alugar, R$ 3.100 por mês, IPTU R$ 160 por mês
BR|temporary|420|BRL|apartment|-|2|Apartamento de 2 quartos para temporada, diária de R$ 420
BR|sale|650000|BRL|apartment|88|3|Apartamento de 3 quartos à venda, 88 m², R$ 650.000, vaga extra R$ 35.000
BR|rent|5200|BRL|commercial|110|-|Loja comercial para alugar com 110 m², R$ 5.200 por mês
BR|sale|310000|BRL|apartment|-|2|Apartamento de 2 quartos à venda, de R$ 335.000 por R$ 310.000
BR|sale|2100000|BRL|house|360|4|Casa à venda em Vila Mariana com 4 quartos, 360 m² construídos, R$ 2.100.000, IPTU R$ 7.800 por ano
UAE|sale|1780000|AED|apartment|114.27|2|2 bedroom apartment for sale, 1,230 sq ft, AED 1,780,000, service charge AED 18,500 per year
UAE|rent|-|-|apartment|-|2|2 bedroom apartment for rent, AED 135,000 per year, agency fee AED 6,750
UAE|sale|6800000|AED|house|390.19|4|4 bedroom villa for sale, 4,200 sq ft built up area, plot 5,500 sq ft, AED 6,800,000
UAE|rent|13500|AED|house|-|3|3 bedroom townhouse for rent, AED 13,500 per month
UAE|sale|699000|AED|apartment|-|-|Studio apartment for sale, AED 699,000, rental income AED 52,000 per year
UAE|temporary|600|AED|apartment|-|2|2 bedroom apartment, holiday let, AED 600 per night
UAE|rent|-|-|office|139.35|-|Office for rent, 1,500 sq ft, AED 165,000 per year
UAE|sale|2950000|AED|house|-|3|3 bedroom townhouse for sale, was AED 3,100,000, now AED 2,950,000
UK|sale|385000|GBP|house|97.55|3|3 bedroom terraced house for sale, 1,050 sq ft, £385,000, council tax £1,960 per year
UK|rent|1550|GBP|apartment|-|2|2 bedroom flat to rent, £1,550 per month, deposit £1,788
UK|sale|275000|GBP|apartment|-|1|1 bedroom flat for sale, £275,000, service charge £2,100 per year, ground rent £300 per year
UK|sale|1450000|GBP|house|-|5|5 bedroom detached house for sale, guide price £1,450,000
UK|rent|2650|GBP|house|-|4|4 bedroom house to let, £2,650 pcm (£612 pw)
UK|rent|-|-|apartment|-|1|1 bedroom flat to rent, £340 pw
UK|sale|110000|GBP|land|-|-|Building plot for sale, £110,000, outline planning
UK|temporary|155|GBP|house|-|3|3 bedroom cottage, holiday let, £155 per night
UK|sale|330000|GBP|apartment|-|2|2 bed flat for sale in Farm House Court, offers over £330,000
UK|rent|1200|GBP|commercial|51.1|-|Commercial unit to let, 550 sq ft, £1,200 pcm
UK|sale|460000|GBP|house|-|3|Home sweet home: 3 bed house for sale at £460,000, reduced from £479,000
US|sale|362500|USD|house|-|3|$362,500 | 3bd 2ba | House for sale in Penthouse Hill | Est. $2,540/mo | HOA $0/mo | Price cut $12,500
US|rent|1575|USD|apartment|-|1|hey! subletting my 1br apartment for rent, 1575 usd a month, utilities are like $90, deposit $800
US|sale|1200000|USD|house|-|4|4bd house for sale, 1.2M USD, no HOA, lot rent none, solar owned
US|rent|2300|USD|house|102.19|3|🏠 3/2 house, 3 bed, for rent 🔑 1,100 sqft 💵 $2,300/mo 🐶 $300 pet deposit
US|sale|289000|USD|apartment|-|2|2br condo for sale $289,000 / HOA $355 / taxes $2,900 / rents for $1,950
AR|sale|86000|USD|apartment|43|1|vendo depto 1 dorm 43mts2 en villa crespo u$s86000 exp $70mil apto credito
AR|rent|520000|ARS|apartment|-|1|alquilo depto 1 dorm $520mil + exp $68mil. ingreso: mes + deposito = $1.040.000
AR|sale|265000|USD|house|230|3|✅ Casa en venta ✅ 3 dormitorios ✅ 230 m2 cub ✅ USD265.000 ✅ Exp $0
AR|sale|159000|USD|apartment|-|3|USD 159.000 | Depto en venta | 3 dorm | Exp. $ 170.000 | Cochera fija USD 22.000
AR|rent|850|USD|apartment|-|2|USD 850/mes | Depto 2 dorm en alquiler | Exp. $ 130.000 | 📍 Villa Luro
MX|sale|1980000|MXN|house|110|3|🏡 casa en venta 3 rec 110m2 const 🏡 $1,980,000 🏡 enganche del 10% $198,000 🏡 villas del real
MX|rent|11000|MXN|apartment|-|2|rento depa 2 rec 11 mil pesos al mes, deposito 11 mil, mantenimiento 600 pesos
MX|sale|6400000|MXN|house|-|4|casa en venta 4 rec, 6.4 mdp, a tratar, predial 7 mil pesos
MX|sale|2240000|MXN|apartment|68|2|2 rec / 68 m2 / departamento en venta / $2,240,000 / mantto $1,500
ES|sale|187500|EUR|apartment|74|2|vendo piso 74m2 2 hab 187500€ comunidad 50€ sin agencias
ES|rent|1025|EUR|apartment|-|2|piso en alquiler 2 hab 1025€/mes + 1 mes fianza 1025€ + luz 40€
ES|sale|1300000|EUR|house|410|5|Casa en venta | 5 hab | 410 m² construidos | 1,3 millones de euros | parcela 2.000 m²
BR|sale|379000|BRL|apartment|58|2|vendo apto 2q 58m2 2 quartos r$379.000 cond r$450 iptu r$70 aceito carro
BR|rent|1600|BRL|apartment|-|1|alugo apto 1 quarto r$1.600 + cond r$350, caução r$3.200
BR|sale|1250000|BRL|house|220|4|Casa à venda 4 quartos 220m² R$ 1,25 milhão, condomínio R$ 780
UAE|sale|1275000|AED|apartment|73.86|1|1 BR apartment for sale | 795 sqft | 1.275 million AED | rented till March AED 88k
UAE|rent|-|-|apartment|-|2|2 BR apartment for rent 145k AED per year 4 chqs
UK|sale|232500|GBP|house|-|2|2 bed house for sale £232,500 ono, council tax £1,540, rent potential £950pcm
UK|rent|1350|GBP|apartment|-|2|2 bed flat to rent 1350 GBP pcm, bills £180pcm, deposit £1557
UK|sale|715000|GBP|house|143.07|4|4 bed house for sale £715k 1,540 sq ft, stamp duty £23k, EPC B`,
  'batch 9': String.raw`US|sale|524000|USD|house|213.68|4|$524,000 · 4 bd · 3 ba · 2,300 sqft · House for sale · Est. $3,480/mo · HOA $72/mo
US|sale|347500|USD|apartment|94.76|2|Asking 347500 USD for this 2 bedroom condo for sale, 1,020 sqft, HOA dues 298 USD
US|rent|1725|USD|apartment|-|2|2br/1ba apt for rent off House Ave. $1725/mo + $50 water. $500 off first month!
US|rent|2050|USD|house|-|3|3 bed house for rent, Section 8 ok, $2,050/month, $2,050 security, 1 yr lease
US|sale|98000|USD|land|-|-|Land for sale: two lots, $98,000 total, taxes $310/yr
US|sale|1799000|USD|house|315.87|5|Luxury home for sale! 5 bedrooms, 3,400 square feet, $1,799,000. Carriage house rents for $1,800 a month.
US|temporary|210|USD|house|-|3|3 bedroom cottage vacation rental $210 nightly / $1,300 weekly / $4,200 monthly
US|sale|405000|USD|house|-|3|3bd house for sale, was 429k, now $405k, $10k seller credit
US|rent|1150|USD|-|-|1|1 bedroom for rent in shared home... $1,150/mo all bills paid
US|sale|640000|USD|commercial|297.29|-|Commercial building for sale | 3,200 sqft | $640,000 | $200/sqft | rents $5,100/mo
US|rent|3100|USD|commercial|139.35|-|Retail / commercial space for lease 1,500 sq ft, $3,100 mo., $6,200 deposit
US|sale|275000|USD|house|-|2|"Cozy home, big heart" - 2 bed bungalow for sale $275,000 obo
US|sale|315000|USD|apartment|-|2|2 bed townhouse-style condo for sale $315,000, monthly condo fee $410
US|rent|2650|USD|house|-|3|Townhome for rent 3 bed: $2,650-$2,750/mo depending on lease term
AR|sale|112000|USD|apartment|57|2|dpto 3 amb 2 dorm en venta 57m2 villa santa rita U$S 112.000 exp 95.000 pesos
AR|sale|178000|USD|house|145|3|CASA EN VENTA VILLA BOSCH 3 DORM 145 M2 CUB USD 178.000 TOMO DEPTO EN PARTE DE PAGO
AR|rent|720000|ARS|house|-|2|casa en alquiler 2 dorm $720.000 x mes, 2 mascotas max, exp no paga
AR|rent|460000|ARS|apartment|33|-|monoambiente en alquiler 33 m2 $460.000 / expensas $51.000 / servicios $30.000 aprox
AR|sale|63000|USD|land|800|-|lote en venta 800 m2 USD 63.000 escritura, o USD 25.000 + 30 cuotas USD 1.500
AR|sale|235000|USD|apartment|105|3|En venta: departamento 3 dormitorios 105 m2 con cochera USD 235.000; sin cochera USD 215.000
AR|temporary|85000|ARS|house|-|2|alquiler temporario casa 2 dormitorios costa atlantica $85.000 por dia, sena $170.000
AR|sale|142000|USD|ph|90|3|PH 3 dorm en venta, 90 m2, usd 142000, entrega inmediata, impuestos $ 28.000
AR|rent|1250|USD|apartment|-|3|3 dormitorios depto alquiler anual USD 1.250/mes expensas USD 280
AR|sale|390000|USD|commercial|210|-|Venta de local comercial de 210 m2. USD 390.000. Renta $ 2.300.000 por mes con contrato
AR|rent|1900|USD|office|140|-|Oficinas en alquiler 140 m2 USD 1.900 por mes + IVA. Expensas $ 260.000
AR|sale|101500|USD|apartment|-|2|Última unidad: depto 2 dormitorios en venta USD 101.500 (lista USD 107.000)
AR|sale|530000|USD|house|-|5|Casa de 5 dormitorios en venta zona Casa Rosada? no: Beccar. USD 530.000
MX|sale|2790000|MXN|house|150|3|CASA EN VENTA 3 RECAMARAS 150 M2 CONSTRUCCION 135 M2 TERRENO $2,790,000.00 M.N.
MX|rent|10500|MXN|apartment|62|2|depa en renta 62m2 2 recamaras 10,500 pesos mensuales deposito 10,500 pesos
MX|sale|4450000|MXN|apartment|120|3|Departamento en venta, 3 rec, 120 m2, $4,450,000, mantenimiento mensual de $3,300
MX|rent|34000|MXN|house|-|3|Casa amueblada en renta 3 recámaras $34,000 al mes / sin muebles $29,000 al mes
MX|sale|520000|MXN|land|180|-|terreno en venta 180m2 $520,000 pesos escriturado, mensualidades $6,900
MX|sale|1320000|MXN|house|72|2|Casa en venta en Fraccionamiento Villa Fontana, 2 rec, 72 m2 construcción, $1,320,000
MX|temporary|1950|MXN|apartment|-|2|depa 2 recamaras renta por noche $1,950 minimo 2 noches fin de semana $4,500
MX|sale|515000|USD|house|-|3|House for sale San Miguel de Allende 3 bedrooms $515,000 USD, annual tax $480 USD
MX|rent|1600|USD|apartment|-|2|Condo for rent in Cabo, 2 bedrooms, $1,600 USD a month, 6 month minimum
MX|sale|3990000|MXN|commercial|130|-|Local comercial en venta 130 m2 $3,990,000 con inquilino paga $27,000 al mes
MX|rent|40000|MXN|commercial|200|-|Local comercial en renta 200 m2 $40,000 mensuales ($200 por m2)
MX|sale|7100000|MXN|house|360|4|Casa nueva en venta: 4 recámaras, 360 m2 construidos, antes $7,450,000, hoy $7,100,000
ES|sale|205000|EUR|apartment|76|3|piso en venta 3 hab. 76 m2, 205.000 €, c. comunidad 58 €/mes, hipoteca desde 690 €/mes
ES|rent|890|EUR|apartment|55|1|alquilo apartamento 1 dormitorio 55 m2 890 €/mes gastos aparte 60 €
ES|sale|1490000|EUR|house|430|6|Villa en venta con piscina, 6 dormitorios, 430 m² construidos, 1.490.000 €
ES|sale|131000|EUR|commercial|85|-|Local comercial en venta 85 m² 131.000 € alquilado en 800 €/mes hasta 2029
ES|rent|1750|EUR|house|-|3|Adosado, casa en alquiler, 3 dormitorios, 1.750 €/mes, fianza de 3.500 €
ES|temporary|900|EUR|apartment|-|2|Apartamento 2 dormitorios alquiler vacacional 900 € por semana en julio
ES|sale|246000|EUR|apartment|-|3|Piso en venta 3 dormitorios. De 259.000 € a 246.000 €
ES|sale|39000|EUR|land|600|-|Terreno en venta 600 m² por 39.000 €
ES|rent|1300|EUR|office|100|-|Oficina en alquiler 100 m² 1.300 € al mes + IVA
ES|sale|279000|EUR|house|150|4|Casa de pueblo en venta en Villacarriedo, 4 hab, 150 m², 279.000 €, reforma integral 2018 (60.000 €)
ES|rent|1020|EUR|apartment|-|2|Tu casa en Madrid: piso en alquiler 2 hab. desde 1.020 €/mes
BR|sale|495000|BRL|apartment|78|3|apartamento à venda 3 quartos 78m2 R$495.000 cond. 580 reais iptu 90 reais
BR|rent|1850|BRL|apartment|48|2|apto para alugar 2 quartos 48 m² R$ 1.850/mês (já com condomínio)
BR|sale|1190000|BRL|house|215|4|Casa à venda 4 quartos 215 m² construídos R$ 1.190.000 aceita apto até R$ 500.000
BR|rent|3900|BRL|house|-|3|casa 3 quartos aluguel R$ 3.900 mensais + IPTU R$ 210
BR|sale|89000|BRL|land|250|-|Lote à venda 250 m² R$ 89.000 ou entrada R$ 20.000 + 120x R$ 899
BR|temporary|700|BRL|house|-|4|Casa 4 quartos temporada Búzios R$ 700 por noite taxa R$ 200
BR|sale|1080000|BRL|apartment|110|3|Apartamento 3 quartos à venda 110 m² por R$ 1.080.000 (R$ 9.818/m²), condomínio R$ 1.250
BR|rent|2800|BRL|office|45|-|Escritório para alugar 45 m² R$ 2.800 por mês, condomínio R$ 700
BR|sale|349000|BRL|apartment|-|2|Apartamento 2 quartos à venda. Preço: R$ 349.000. Alugado por R$ 1.700
BR|sale|560000|BRL|commercial|90|-|Loja comercial à venda, 90 m², R$ 560.000, condomínio R$ 640
BR|rent|1450|BRL|apartment|-|1|Apartamento 1 quarto aluguel R$ 1.450, pacote total R$ 1.980
BR|sale|799000|BRL|house|165|3|Casa em Vila Nova à venda, 3 quartos, 165 m², era R$ 850.000, agora R$ 799.000
UAE|sale|2050000|AED|apartment|122.63|2|2 beds apartment for sale 1,320 sqft AED 2,050,000 negotiable, SC AED 16/sqft
UAE|rent|-|-|apartment|-|1|1 bed apartment for rent AED 72,000 annually, 1 cheque AED 70,000
UAE|sale|9300000|AED|house|529.55|5|5 beds villa for sale, BUA 5,700 sqft, plot 8,000 sqft, AED 9,300,000
UAE|rent|7500|AED|apartment|-|1|1 bedroom apartment for rent, AED 7,500 p/m, deposit AED 2,000
UAE|sale|745000|AED|apartment|-|1|1 bed apartment for sale AED 745,000, on payment plan 1% (AED 7,450) monthly
UAE|temporary|350|AED|apartment|-|-|Studio apartment holiday let from AED 350 per night
UAE|sale|3900000|AED|office|185.81|-|Office for sale 2,000 sqft AED 3,900,000 rented AED 290,000 yearly
UAE|rent|-|-|house|-|4|4 bed villa for rent, AED 320k per annum, 2 cheques
UAE|sale|12000000|AED|land|1114.84|-|Land for sale 12,000 sqft AED 12,000,000
UAE|rent|15000|AED|house|-|3|Villa for rent 3 beds AED 15,000/month bills excluded
UK|sale|299995|GBP|house|-|3|3 bed semi house for sale £299,995 help to buy, deposit from £14,999
UK|rent|1025|GBP|apartment|-|1|1 bed flat to let £1,025 per calendar month (bills approx £120)
UK|sale|640000|GBP|house|134.71|4|4 bedroom house for sale, 1,450 sq ft, £640,000 (£441 per sq ft)
UK|sale|190000|GBP|apartment|-|2|2 bed flat for sale £190,000, current rent £875 pcm, service charge £1,300 pa
UK|rent|-|-|house|-|3|3 bed house to let £395 per week, deposit £1,975
UK|sale|2250000|GBP|house|-|5|Townhouse for sale in Villa Road, 5 bedrooms, £2,250,000
UK|temporary|120|GBP|apartment|-|2|2 bed apartment holiday let £120 per night, £700 per week
UK|rent|3000|GBP|commercial|139.35|-|Commercial unit to let 1,500 sq ft £3,000 pcm, premium £20,000
UK|sale|230000|GBP|house|-|2|A house you will love to call home. 2 bed terrace for sale, £230,000 - £240,000
UK|rent|1700|GBP|house|-|3|3 bed house to rent, £1,700 pcm, reduced from £1,800 pcm
UK|sale|55000|GBP|land|-|-|Plot for sale £55,000 near Office Lane
AR|sale|87000|USD|apartment|42|1|Precio: USD 87.000\nDepartamento en venta\nVilla General Mitre\n1 dormitorio\n42 m2\nExpensas: $ 66.000
AR|rent|600000|ARS|apartment|-|2|Precio: $ 600.000\nExpensas: $ 85.000\nDepartamento en alquiler\n2 dormitorios\n📍 Villa Casa 3400
MX|sale|2150000|MXN|house|118|3|Precio: $2,150,000\nCasa en venta\n3 recámaras\n118 m2 de construcción\nMantenimiento: $750\n📍 Privada Villas 12
ES|sale|168000|EUR|apartment|70|2|Precio: 168.000 €\nPiso en venta\n2 habitaciones\n70 m²\n📍 Calle Casas 14
BR|sale|270000|BRL|apartment|50|2|Preço: R$ 270.000\nApartamento à venda\n2 quartos\n50 m²\n📍 Rua Casa Branca, 90
UK|sale|415000|GBP|apartment|65.03|2|Price: £415,000\nFlat for sale\n2 bedrooms\n700 sq ft\n📍 9 Villa Mews
US|rent|1980|USD|apartment|83.61|2|Rent: $1,980\nApartment for rent\n2 beds\n900 sqft\n📍 14 House St\nParking: $90
US|sale|450000|USD|house|-|3|Home for sale: 3 bed, $450,000 - $475,000 value range. Mortgage est. $2,980/mo
AR|sale|132000|USD|apartment|-|2|Depto 2 dorm en venta, USD 132.000 / $ 158.000.000 al cambio de hoy
MX|sale|3500000|MXN|house|-|3|Casa 3 rec en venta $3,500,000 MXN (aprox. $195,000 USD)
ES|rent|1200|EUR|apartment|-|2|Piso 2 habitaciones en alquiler entre 1.200 € y 1.300 € al mes
BR|sale|600000|BRL|apartment|80|3|Apartamento 3 quartos à venda, 80 m², entre R$ 600.000 e R$ 640.000
UK|sale|350000|GBP|house|-|3|3 bed house for sale, between £350,000 and £375,000
UAE|sale|1400000|AED|apartment|-|1|1 bed apartment for sale 1.4M - 1.6M AED handover 2028
US|rent|1300|USD|apartment|-|1|1 bed apartments for rent $1.3K–$1.6K per month`,
  'batch 10': String.raw`US|sale|612000|USD|house|227.61|4|Welcome to 18 Lofts Lane! 4 bed 3 bath house for sale, 2,450 sq ft. $612,000. Taxes $9,870/yr. HOA $42/mo.
US|sale|238000|USD|apartment|-|1|Investor special: 1 bed condo for sale, tenant pays $1,450/mo, price $238,000, HOA $265
US|rent|2250|USD|apartment|85.47|2|Modern 2 bedroom apartment for rent, 920 sqft, first month $1,125 then $2,250/mo
US|rent|1895|USD|house|-|3|3 bedroom house for rent: rent $1,895, deposit $1,895, total move-in $3,790
US|sale|949000|USD|house|260.13|4|House for sale $949,000 (Redfin estimate $962,413) 4 beds 2,800 sq ft $339/sq ft
US|sale|64900|USD|land|-|-|1.8 acres of land for sale, $64,900 cash or $6,900 down and $690/month
US|rent|1450|USD|office|74.32|-|Office for rent, 800 sq ft, $1,450/month, 1 year lease
US|temporary|159|USD|apartment|-|1|1 bedroom apartment - short-term rental - $159/night avg - $75 cleaning
US|sale|1100000|USD|house|-|5|Price drop of $50,000 - 5 bedroom house for sale now at $1,100,000
US|rent|3750|USD|apartment|116.13|3|Penthouse for rent, 3 bedrooms, 1,250 sf, asking $3,750 monthly, broker fee one month
US|sale|205000|USD|house|-|3|Handyman special! Home for sale 3 beds $205,000 needs $40,000 in work
US|sale|430000|USD|apartment|-|2|Two bed loft... 2 bed loft for sale $430,000, assessments $515 per month incl. heat
US|rent|1350|USD|apartment|-|1|Rent only $1,350! 1 bed apartment for rent. Regular rent $1,450
US|sale|785000|USD|house|-|4|Selling our family home: 4 bedrooms, for sale by owner at $785,000, bought for $390,000
AR|sale|147500|USD|apartment|73|3|Vendo departamento 4 ambientes con 3 dormitorios y 73 m2 cubiertos en Villa Pueyrredón. Pido USD 147.500. Expensas $ 134.000
AR|rent|505000|ARS|apartment|39|1|Alquiler 2 ambientes, depto 1 dormitorio 39 m2. Alquiler $505.000, expensas $62.000, total $567.000
AR|sale|96000|USD|house|-|2|Casa en venta 2 dormitorios en Villa Tesei USD 96.000. Se escucha oferta contado USD 90.000
AR|sale|41000|USD|land|350|-|Terreno 350 m2 en venta USD 41.000, 50% anticipo USD 20.500, saldo en 12 meses
AR|sale|340000|USD|house|250|4|Tu próximo hogar: casa en venta 4 dormitorios 250 m2 cubiertos 700 m2 terreno USD 340.000
AR|rent|990000|ARS|house|-|3|Casa 3 dormitorios en alquiler $990.000 mensuales. Impuestos $45.000. Garantía $990.000
AR|temporary|110|USD|apartment|-|2|Depto 2 dormitorios alquiler temporario Palermo USD 110 por noche, USD 2.300 por mes
AR|sale|69500|USD|apartment|35|-|Monoambiente 35 m2 en venta, piso 9, USD 69.500, exp. $49.000, renta potencial $ 330.000
AR|sale|275000|USD|commercial|160|-|Local comercial 160 m2 en venta, dos plantas, USD 275.000, expensas $ 88.000
AR|rent|750|USD|apartment|-|2|Depto 2 dormitorios en alquiler sin amoblar USD 750, amoblado USD 900
AR|sale|162000|USD|ph|105|3|PH 3 dormitorios 105 m2 en venta, sin expensas, a metros de Plaza Casa Grande, USD 162.000
AR|sale|128000|USD|apartment|60|-|Departamento en venta 60 m2 | USD 128.000 | U$S 2.133/m2 | $ 99.000 expensas
MX|sale|3275000|MXN|house|170|3|Casa en venta, tres niveles, 3 recámaras, 170 m2 construcción, $3,275,000, cuota vecinal $650
MX|rent|13800|MXN|apartment|-|2|Departamento 2 recámaras en renta. $13,800 mensuales. Incluye mantenimiento. Depósito $13,800
MX|sale|1450000|MXN|apartment|56|2|Remato departamento en venta 56 m2 2 recámaras $1,450,000 (valor comercial $1,700,000)
MX|sale|2850000|MXN|land|1500|-|Terreno en venta de 1,500 m2 en esquina, $2,850,000, $1,900 el m2
MX|rent|65000|MXN|house|450|5|Residencia, casa en renta de 5 recámaras, 450 m2 de construcción, $65,000 al mes, jardinero $2,000
MX|sale|4999000|MXN|house|-|3|Casa en venta en Villas de Metepec, 3 recámaras, precio $4,999,000, apartado $20,000
MX|temporary|3200|MXN|house|-|3|Casa 3 recámaras renta por noche $3,200, fin de semana largo $11,000, renta temporal
MX|sale|268000|USD|apartment|75|2|Condo for sale 75 m² 2 bedrooms $268,000 USD closing costs $12,000 USD
MX|rent|30000|MXN|commercial|100|-|Local comercial en renta 100 m2, $30,000 mensuales, dos meses de depósito $60,000
MX|sale|2050000|MXN|house|-|3|Tu casa en Querétaro: casa en venta, 3 recámaras, desde $2,050,000
MX|rent|8900|MXN|apartment|-|1|Mini depa 1 recámara en renta $8,900 con servicios, sin servicios $8,000
ES|sale|227000|EUR|apartment|83|3|Piso en venta de 83 m² con 3 dormitorios en Villa de Vallecas, 227.000 €, comunidad 48 €
ES|rent|1275|EUR|apartment|65|2|Piso en alquiler 65 m² 2 dormitorios, 1.275 €/mes, seguro de impago a cargo del propietario
ES|sale|610000|EUR|house|290|5|Casa independiente en venta 290 m² construidos 5 dormitorios 610.000 €, parcela 850 m²
ES|sale|102000|EUR|apartment|-|1|Apartamento 1 dormitorio en venta 102.000 €, financiación hasta 90% (cuota 420 €/mes)
ES|rent|2100|EUR|house|-|4|Chalet en alquiler, 4 dormitorios, renta mensual 2.100 €, fianza 4.200 €
ES|temporary|75|EUR|apartment|-|1|Apartamento 1 dormitorio alquiler vacacional 75 €/noche, limpieza 50 €
ES|sale|82000|EUR|commercial|50|-|Local comercial en venta de 50 m², 82.000 €, renta actual 480 €/mes
ES|sale|156000|EUR|land|1100|-|Parcela en venta de 1.100 m², 156.000 €, edificabilidad 300 m²
ES|rent|1100|EUR|apartment|-|3|Piso 3 habitaciones en alquiler para estudiantes 1.100 €/mes, 370 € por habitación
ES|sale|435000|EUR|apartment|112|3|Dúplex, piso en venta, 3 dormitorios, 112 m² construidos, terraza de 60 m², 435.000 €
BR|sale|359000|BRL|apartment|56|2|Apartamento 56 m² à venda, 2 quartos, andar alto, R$ 359.000, condomínio R$ 420, IPTU isento
BR|rent|2700|BRL|apartment|-|3|Alugo apartamento 3 quartos: aluguel R$ 2.700, condomínio R$ 690, IPTU R$ 130, total R$ 3.520
BR|sale|1470000|BRL|house|250|4|Casa à venda 4 quartos 250 m² de construção, R$ 1.470.000, documentação ok, estuda permuta R$ 700.000
BR|sale|125000|BRL|land|300|-|Lote de 300 m² à venda R$ 125.000 entrada de R$ 25.000
BR|rent|4300|BRL|house|-|3|Casa em condomínio para alugar 3 quartos R$ 4.300 por mês, condomínio R$ 600
BR|temporary|280|BRL|apartment|-|1|Apartamento 1 quarto temporada R$ 280 a diária, R$ 1.700 a semana
BR|sale|850000|BRL|commercial|150|-|Prédio comercial à venda 150 m² R$ 850.000 renda mensal R$ 6.200
BR|rent|1290|BRL|apartment|-|1|Kitnet, apartamento 1 quarto, aluguel de R$ 1.290 com água inclusa
BR|sale|570000|BRL|apartment|82|3|Apartamento 3 quartos à venda, 82 m², R$ 570.000, faltam R$ 120.000 do financiamento
BR|sale|460000|BRL|house|-|2|Realize seu sonho! Casa à venda 2 quartos na Vila Casa Nova R$ 460.000
UAE|sale|1590000|AED|apartment|104.52|2|2 bed apartment for sale 1,125 sqft AED 1,590,000, agency 2%, DLD 4% AED 63,600
UAE|rent|-|-|apartment|-|1|1 bed apartment for rent, 85,000 AED yearly, 4 payments
UAE|rent|8800|AED|apartment|-|1|1 bed apartment for rent, 8,800 AED monthly, 1 month deposit 8,800 AED
UAE|sale|5750000|AED|house|324.97|4|4 bed villa for sale 3,498 sqft AED 5,750,000 original price AED 4,200,000
UAE|sale|630000|AED|apartment|-|-|Studio apartment for sale AED 630,000 with tenant paying AED 48,000 per year
UAE|temporary|420|AED|apartment|-|1|1 bed apartment vacation rental AED 420 per night, AED 2,600 per week
UAE|rent|-|-|commercial|111.48|-|Commercial shop for rent 1,200 sqft AED 240,000 per year
UAE|sale|3480000|AED|house|-|3|3 bed townhouse for sale starting from AED 3,480,000, 10% booking AED 348,000
UAE|sale|2700000|AED|apartment|-|2|2 bed penthouse for sale, asking 2.7 million AED, paid 1.1 million AED so far
UK|sale|347500|GBP|house|-|3|3 bed house for sale, offers over £347,500, council tax £167 per month
UK|rent|1475|GBP|apartment|-|2|2 bed flat to rent £1,475 pcm (equivalent to £340 pw)
UK|sale|182000|GBP|apartment|-|1|1 bed flat for sale £182,000, service charge £95 per month, currently let at £825 pcm
UK|sale|995000|GBP|house|204.39|5|5 bed detached house for sale 2,200 sq ft £995,000 with annexe flat
UK|rent|-|-|apartment|-|2|2 bed flat to let, £425 per week inc. bills, £50 per week parking
UK|sale|70000|GBP|land|-|-|Woodland, land for sale, 6 acres, £70,000
UK|rent|1595|GBP|house|-|3|3 bed house to rent, rent £1,595 per month, council tax £158 per month
UK|temporary|99|GBP|house|-|2|2 bed cottage holiday let from £99 per night
UK|sale|520000|GBP|apartment|78.97|2|2 bed apartment for sale 850 sq ft £520,000 (£612 psf), ground rent £350 pa
UK|sale|415000|GBP|house|-|3|New home! 3 bed house for sale £415,000 with £12,000 deposit contribution
UK|rent|1150|GBP|office|46.45|-|Office to let 500 sq ft £1,150 pcm, service charge £140 pcm
AR|sale|109000|USD|apartment|54|2|USD 109.000\nVenta\nDepartamento\n2 dormitorios\n54 m² cubiertos\nExpensas $ 91.000\n📍 Casa Amarilla 410
AR|rent|1350|USD|house|190|4|USD 1.350\nAlquiler\nCasa\n4 dormitorios\n190 m² cubiertos\nExpensas $ 300.000
MX|sale|4120000|MXN|house|188|3|$4,120,000\nVenta\nCasa\n3 recámaras\n188 m² construidos\nMantenimiento $1,100
MX|rent|17500|MXN|apartment|82|2|$17,500\nRenta\nDepartamento\n2 recámaras\n82 m²\nMantenimiento $1,900
ES|sale|342000|EUR|apartment|97|3|342.000 €\nVenta\nPiso\n3 dormitorios\n97 m²\nComunidad 80 €
BR|rent|3050|BRL|apartment|75|3|R$ 3.050\nAluguel\nApartamento\n3 quartos\n75 m²\nCondomínio R$ 810
UK|rent|1325|GBP|apartment|55.74|1|£1,325 pcm\nTo let\nFlat\n1 bedroom\n600 sq ft\nDeposit £1,528
UAE|sale|1925000|AED|apartment|118.45|2|AED 1,925,000\nFor sale\nApartment\n2 bedrooms\n1,275 sqft\nService charge AED 19,000
US|sale|379900|USD|house|153.29|3|$379,900\nFor sale\nHouse\n3 beds\n1,650 sqft\nEst. payment $2,610/mo\n📍 5 Condo Cir
US|rent|2150|USD|apartment|88.26|2|$2,150/mo\nFor rent\nCondo\n2 beds\n950 sqft\nPet rent $45/mo
MX|sale|5650000|MXN|house|-|4|Casa en venta 4 recámaras de $5,650,000 a $6,100,000 según acabados
AR|rent|880000|ARS|apartment|-|3|Alquiler departamento 3 dormitorios $ 880.000 a $ 950.000 mensuales
BR|sale|330000|BRL|apartment|-|2|Apartamentos à venda de 2 quartos de R$ 330.000 até R$ 390.000
ES|sale|210000|EUR|apartment|-|2|Pisos en venta de 2 dormitorios: 210.000-255.000 €
UK|rent|900|GBP|apartment|-|1|1 bed flats to rent £900-£1,050 pcm
US|sale|350000|USD|house|-|3|3 bed homes for sale $350K-$420K`,
  'batch 11': String.raw`US|sale|419900|USD|house|195.1|3|Charming Cape house for sale on Cottage Street. 3 bedrooms, 2,100 sq ft. Price $419,900. Heating costs about $180/mo.
US|sale|1275000|USD|apartment|-|3|3 bed co-op apartment for sale, $1,275,000, maintenance $2,140 monthly, flip tax $20,000
US|rent|2700|USD|apartment|-|2|Two-bedroom... 2 bedroom flat for rent. $2,700/month. Key deposit $100. Move in cost $5,400
US|rent|1295|USD|apartment|55.74|1|1 bed apartment for rent, 600 sq ft, rent $1,295, water/sewer $55, internet $60
US|sale|365000|USD|house|-|4|4 bedroom house for sale $365,000, FHA ok, monthly around $2,700 with 3.5% down ($12,775)
US|sale|52000|USD|land|-|-|Building lot for sale, utilities at road, $52,000, survey cost $900
US|sale|2350000|USD|commercial|789.68|-|Commercial property for sale 8,500 sq ft $2,350,000 cap rate 6.4% NOI $150,400
US|temporary|145|USD|apartment|-|1|Vacation rental 1 bedroom condo $145 a night plus tax, weekly discount $100
US|sale|599000|USD|house|-|4|Home for sale 4 bed. Offered at $599,000; neighbors sold at $640,000
US|rent|2895|USD|house|-|4|4 bed house for rent. $2,895 monthly. Lease to own: $15,000 option fee
US|sale|172500|USD|apartment|-|1|1 bed condo for sale, $172,500 cash only, dues $389, special assessment paid
US|rent|1980|USD|commercial|102.19|-|Commercial suite for rent 1,100 sq ft at $1,980 per month, buildout credit $5,000
AR|sale|107000|USD|apartment|53|2|Departamento en venta 2 dormitorios 53 m2 en calle Casa Real 120, USD 107.000, expensas $ 89.000
AR|rent|575000|ARS|apartment|45|1|Alquiler departamento 1 dormitorio 45 m2: $575.000 por mes, primer mes bonificado $400.000, expensas $69.000
AR|sale|315000|USD|house|240|4|Casa 4 dormitorios en venta 240 m2 cubiertos USD 315.000, impuesto municipal $ 40.000
AR|sale|23000|USD|land|300|-|Lote 300 m2 en venta. USD 23.000 contado. Cuotas de USD 350
AR|rent|1400000|ARS|office|95|-|Oficina en alquiler, 95 m2, $ 1.400.000 mensuales, expensas $ 310.000
AR|temporary|75000|ARS|apartment|-|1|Depto 1 dormitorio por noche $75.000, alquiler temporario, limpieza $20.000
AR|sale|99900|USD|ph|64|2|PH 2 dormitorios en venta, 64 m2, USD 99.900 retasado, valor original USD 110.000
AR|sale|193000|USD|apartment|90|3|Departamento 3 dormitorios en venta, 90 m2, con renta de $ 800.000 hasta marzo, USD 193.000
AR|rent|2200|USD|house|300|4|Casa 4 dormitorios 300 m2 en alquiler por USD 2.200, expensas USD 450, garantia propietaria
AR|sale|580000|USD|warehouse|1200|-|Galpón en venta 1.200 m2 USD 580.000, renta USD 4.800 mensuales
MX|sale|2475000|MXN|house|138|3|Casa en venta 3 recámaras 138 m2 de construcción $2,475,000, valor avalúo $2,600,000, enganche $247,500
MX|rent|14900|MXN|apartment|76|2|Departamento en renta 76 m2 2 recámaras $14,900 mensual, internet $500, depósito $14,900
MX|sale|1850000|MXN|land|500|-|Terreno en venta 500 m2 $1,850,000 pesos, predial $2,300
MX|rent|19000|MXN|house|-|3|Casa en renta 3 recámaras, renta de $19,000, vigilancia $700, agua $200
MX|sale|5300000|MXN|apartment|145|3|Penthouse en venta 145 m2 3 recámaras $5,300,000, mantenimiento $5,800, dos bodegas
MX|sale|365000|USD|house|-|3|Home for sale in La Paz, 3 bedrooms, $365,000 USD, furnished add $15,000 USD
MX|temporary|2400|MXN|house|-|2|Casa 2 recámaras, renta por noche, $2,400, persona extra $300
MX|sale|1520000|MXN|commercial|42|-|Local comercial en venta 42 m2 $1,520,000, mantenimiento $1,900
MX|rent|26000|MXN|commercial|80|-|Local comercial en renta 80 m2 a $26,000 al mes, primer mes gratis
MX|sale|3080000|MXN|house|-|3|Precio contado $3,080,000, precio con crédito $3,200,000. Casa en venta 3 recámaras
ES|sale|243000|EUR|apartment|85|3|Piso en venta 3 dormitorios 85 m² 243.000 €, derrama 25 €/mes, comunidad 65 €/mes
ES|rent|1390|EUR|apartment|80|3|Piso en alquiler 80 m² 3 dormitorios 1.390 €/mes, primer mes 695 €
ES|sale|860000|EUR|house|330|5|Chalet en venta 5 dormitorios 330 m² construidos por 860.000 €, valor de mercado 900.000 €
ES|sale|64000|EUR|land|2000|-|Terreno en venta 2.000 m² 64.000 €, IBI 90 €
ES|rent|1650|EUR|commercial|95|-|Local comercial en alquiler 95 m² 1.650 €/mes, dos meses de carencia
ES|temporary|140|EUR|house|-|3|Casa 3 dormitorios alquiler vacacional 140 € noche, 850 € semana
ES|sale|199900|EUR|apartment|-|2|Piso en venta 2 dormitorios, antes: 215.000 €, ahora: 199.900 €
ES|sale|475000|EUR|house|200|4|Casa en venta 4 dormitorios 200 m² 475.000 € a 10 minutos de Villa Real
ES|rent|1000|EUR|office|60|-|Oficina en alquiler 60 m² 1.000 €/mes, comunidad 90 €/mes
BR|sale|402000|BRL|apartment|65|2|Apartamento à venda 2 quartos 65 m² R$ 402.000, condomínio R$ 530, academia inclusa
BR|rent|2150|BRL|apartment|58|2|Apartamento para alugar 2 quartos 58 m² R$ 2.150 por mês, primeiro mês R$ 1.075
BR|sale|995000|BRL|house|185|3|Casa à venda 3 quartos 185 m² R$ 995.000, valor de mercado R$ 1.100.000
BR|sale|110000|BRL|land|500|-|Terreno à venda 500 m² R$ 110.000, sinal R$ 10.000
BR|rent|3400|BRL|house|-|3|Casa para alugar 3 quartos R$ 3.400 por mês, jardinagem R$ 150
BR|temporary|360|BRL|apartment|-|2|Apartamento 2 quartos temporada R$ 360 por noite, hóspede extra R$ 50
BR|sale|1350000|BRL|commercial|220|-|Prédio comercial à venda 220 m² R$ 1.350.000 IPTU R$ 9.000 por ano
BR|rent|4700|BRL|commercial|90|-|Loja comercial para alugar 90 m² R$ 4.700 por mês, condomínio R$ 900
BR|sale|289000|BRL|apartment|-|2|Apartamento 2 quartos à venda por R$ 289.000, valor de tabela R$ 305.000
BR|sale|520000|BRL|house|125|3|Casa à venda, 3 quartos, 125 m², Rua das Vilas, R$ 520.000
UAE|sale|1810000|AED|apartment|108.23|2|2 bed apartment for sale 1,165 sqft AED 1,810,000, mortgage AED 7,900 monthly
UAE|rent|-|-|apartment|-|2|2 bed apartment for rent AED 128,000 yearly, commission AED 6,400
UAE|rent|9900|AED|apartment|-|1|1 bed apartment for rent AED 9,900 monthly, agency AED 2,000
UAE|sale|4600000|AED|house|260.13|4|4 bed townhouse for sale 2,800 sqft AED 4,600,000, service charge AED 11,000
UAE|sale|590000|AED|apartment|-|-|Studio apartment for sale AED 590,000, yearly rent AED 46,000
UAE|temporary|700|AED|apartment|-|2|2 bed apartment holiday let AED 700 per night, cleaning AED 250
UAE|sale|2150000|AED|office|116.13|-|Office for sale 1,250 sqft AED 2,150,000
UAE|rent|-|-|house|-|5|5 bed villa for rent AED 390,000 yearly in 2 cheques
UAE|sale|1330000|AED|apartment|-|1|1 bed apartment for sale AED 1,330,000, launch price AED 1,100,000
UK|sale|372000|GBP|house|-|3|3 bed house for sale on Flat Lane, £372,000, council tax £1,900 pa
UK|rent|1425|GBP|apartment|-|2|2 bed flat to rent £1,425 pcm, first month £712
UK|sale|268000|GBP|apartment|62.25|2|2 bed flat for sale 670 sq ft £268,000, service charge £1,850 pa
UK|sale|1800000|GBP|house|-|6|6 bed house for sale £1,800,000, bought for £1,100,000 in 2014
UK|rent|2300|GBP|house|-|4|4 bed house to rent £2,300 pcm, council tax £210 pcm
UK|rent|-|-|apartment|-|1|1 bed flat to rent £275 pw, deposit £1,375
UK|sale|98000|GBP|land|-|-|Plot for sale £98,000 with outline planning for one house
UK|temporary|115|GBP|apartment|-|1|1 bed apartment holiday let £115 per night, £690 per week
UK|rent|1900|GBP|commercial|88.26|-|Commercial unit to let 950 sq ft £1,900 pcm, rates £600 pcm
US|sale|338000|USD|house|-|3|3 bed house for sale. List price: $338,000. Rehab budget: $25,000. ARV: $410,000
US|rent|1550|USD|house|-|2|2 bed house for rent $1,550/mo, usually $1,650
AR|sale|121000|USD|apartment|59|2|Zonaprop: Departamento 2 dormitorios en Venta, Villa Crespo. USD 121.000. 59 m² cub. Expensas $ 101.500
AR|rent|530000|ARS|apartment|42|1|Argenprop: Departamento en alquiler, 1 dormitorio, 42 m² cubiertos. $530.000 + $58.000 expensas
MX|sale|2925000|MXN|house|160|3|Inmuebles24: Casa en venta, 3 recámaras, 160 m² construidos. MN 2,925,000. Mantenimiento MN 800
ES|sale|254000|EUR|apartment|88|3|Idealista: Piso en venta en calle Villa de Marín, 88 m², 3 hab., 254.000 €
BR|sale|448000|BRL|apartment|70|2|OLX: Apartamento à venda, 2 quartos, 70 m², R$ 448.000. Condomínio R$ 600
UK|sale|329950|GBP|house|-|3|Rightmove: 3 bedroom semi-detached house for sale, Offers in Region of £329,950
UAE|sale|1690000|AED|apartment|102.19|2|Bayut: AED 1,690,000 2 Beds 3 Baths 1,100 sqft apartment for sale
US|sale|467000|USD|house|176.52|3|Zillow: $467,000 3 bds 2 ba 1,900 sqft - House for sale. Est.: $3,102/mo
US|rent|2075|USD|apartment|78.97|2|Zillow: $2,075/mo 2 bds 1 ba 850 sqft - Apartment for rent
AR|sale|89500|USD|apartment|44|1|Vendo depto 1 dormitorio, 44 m2, USD 89.500 a USD 92.000 según piso
MX|rent|12000|MXN|apartment|-|1|Loft en renta 1 recámara de $12,000 a $14,500 mensuales
UK|sale|400000|GBP|house|-|4|4 bed house for sale guide price £400,000 to £425,000
ES|rent|950|EUR|apartment|-|2|Pisos en alquiler 2 dormitorios de 950 € a 1.150 € al mes
BR|rent|1900|BRL|apartment|-|2|Apartamentos para alugar 2 quartos de R$ 1.900 a R$ 2.300 por mês
UAE|sale|1050000|AED|apartment|-|1|1 bed apartments for sale AED 1,050,000 to AED 1,300,000
AR|sale|139000|USD|house|110|3|Vendo casa 3 dormitorios 110 m2 sobre calle Los Lofts, USD 139.000
MX|sale|2360000|MXN|apartment|79|2|Vendo departamento 79 m2 2 recámaras frente a Casa de la Cultura $2,360,000
BR|sale|615000|BRL|apartment|92|3|Vendo apartamento 3 quartos 92 m² perto da Casa de Portugal R$ 615.000`,
  'batch 12': String.raw`US|sale|455000|USD|house|185.81|3|Tudor house for sale, 3 bedrooms, 2,000 sq ft, listed at $455,000, slate roof, two-car garage, taxes around $6,400
US|sale|1625000|USD|apartment|157.94|3|3 bedroom condo for sale with skyline views, 1,700 sq ft, $1,625,000, HOA $1,380 per month, two deeded spaces
US|rent|2350|USD|apartment|-|2|2 bedroom apartment for rent near the park, $2,350 per month, minimum income $7,050 a month
US|rent|1700|USD|house|-|2|2 bedroom cottage for rent, $1,700 a month, credit score 650, deposit $2,000
US|sale|249500|USD|house|-|3|3 bedroom house for sale at $249,500, seller will pay $5,000 of closing costs
US|sale|139000|USD|land|-|-|Land for sale, 12 acres, $139,000, creek and well
US|sale|1050000|USD|commercial|408.77|-|Commercial building for sale, 4,400 sq ft, $1,050,000, annual rent roll $84,000
US|temporary|320|USD|house|-|4|4 bedroom house vacation rental, $320 per night, sleeps 10, security deposit $500
US|sale|699000|USD|house|-|4|4 bedroom house for sale. $699,000. Built by Villa Homes in 2006
US|rent|2900|USD|office|185.81|-|Office for lease, 2,000 sq ft, $2,900 per month, $17.40 per sq ft per year
US|sale|314900|USD|apartment|-|2|2 bedroom condo for sale, reduced $10,100 to $314,900
US|rent|1475|USD|apartment|-|1|1 bedroom apartment for rent, $1,475 per month, valet trash $25, pest control $5
AR|sale|138500|USD|apartment|68|2|Departamento 2 dormitorios en venta, 68 m2, balcón corrido, USD 138.500, expensas de $ 124.000 por mes
AR|rent|615000|ARS|apartment|50|2|Departamento de 2 dormitorios en alquiler, 50 m2, $ 615.000 por mes, expensas de $ 87.000, sellado $ 40.000
AR|sale|208000|USD|house|170|3|Casa de 3 dormitorios en venta, 170 m2 cubiertos, lote de 420 m2, USD 208.000, tasación USD 220.000
AR|sale|31500|USD|land|375|-|Terreno en venta 375 m2 USD 31.500, boleto, posesión inmediata, gastos de escritura USD 1.200
AR|rent|1300000|ARS|commercial|100|-|Local comercial en alquiler 100 m2 $ 1.300.000 por mes, ex panadería
AR|temporary|95|USD|house|-|3|Casa de 3 dormitorios en alquiler temporario, USD 95 por día, 6 personas
AR|sale|116000|USD|ph|78|2|PH de 2 dormitorios en venta en Villa Ballester, 78 m2 cubiertos, USD 116.000, terraza propia
AR|sale|248000|USD|office|130|-|Oficina en venta de 130 m2, USD 248.000, expensas $ 330.000, 2 cocheras
AR|sale|82500|USD|apartment|40|1|Departamento 1 dormitorio en venta, 40 m2, valor USD 82.500, reserva USD 2.000
AR|rent|900|USD|house|-|3|Casa de 3 dormitorios en alquiler en Villa Allende, USD 900 por mes
AR|sale|445000|USD|house|310|5|Casa de 5 dormitorios en venta, 310 m2 cubiertos, USD 445.000, expensas del barrio $ 290.000
AR|sale|129900|USD|apartment|-|2|Departamentos de 2 dormitorios en venta de USD 129.900 a USD 151.000
MX|sale|2990000|MXN|house|155|3|Casa de 3 recámaras en venta, 155 m2 de construcción, $2,990,000, mantenimiento de $850 al mes
MX|rent|16800|MXN|apartment|85|2|Departamento de 2 recámaras en renta, 85 m2, $16,800 al mes, estacionamiento extra $1,000
MX|sale|3850000|MXN|apartment|102|3|Departamento de 3 recámaras en venta, 102 m2, $3,850,000, predial de $4,100
MX|sale|640000|MXN|land|240|-|Terreno en venta de 240 m2, $640,000, a 5 minutos de Villa del Carbón
MX|rent|23000|MXN|house|-|3|Casa de 3 recámaras en renta, $23,000 al mes, mascotas $1,500 extra
MX|sale|11200000|MXN|house|560|5|Casa de 5 recámaras en venta, 560 m2 de construcción, $11,200,000, terreno de 800 m2
MX|temporary|2600|MXN|apartment|-|2|Departamento de 2 recámaras, renta vacacional, $2,600 por noche, limpieza de $700
MX|sale|4200000|MXN|commercial|180|-|Local comercial en venta, 180 m2, $4,200,000, con inquilino
MX|rent|41000|MXN|warehouse|600|-|Bodega en renta, 600 m2, $41,000 al mes, andén de carga
MX|sale|349000|USD|apartment|-|2|2 bedroom condo for sale, $349,000 USD, HOA $280 USD per month
MX|sale|1780000|MXN|apartment|-|2|Departamentos de 2 recámaras en venta, de $1,780,000 a $2,150,000
MX|rent|29500|MXN|office|110|-|Oficina en renta, 110 m2, $29,500 al mes, mantenimiento de $3,600
ES|sale|228000|EUR|apartment|81|3|Piso de 3 dormitorios en venta, 81 m², 228.000 €, comunidad de 55 € al mes, IBI de 310 € al año
ES|rent|1220|EUR|apartment|70|2|Piso de 2 dormitorios en alquiler, 70 m², 1.220 € al mes, garaje opcional 80 € al mes
ES|sale|595000|EUR|house|270|4|Chalet de 4 dormitorios en venta, 270 m² construidos, 595.000 €, parcela de 650 m²
ES|sale|51000|EUR|land|1800|-|Terreno en venta de 1.800 m², 51.000 €
ES|rent|2400|EUR|commercial|160|-|Local comercial en alquiler, 160 m², 2.400 € al mes, fianza de 4.800 €
ES|temporary|115|EUR|apartment|-|2|Apartamento de 2 dormitorios, alquiler vacacional, 115 € por noche
ES|sale|345000|EUR|apartment|98|3|Ático de 3 dormitorios en venta, 98 m² construidos, terraza de 30 m², 345.000 €
ES|sale|172000|EUR|apartment|-|2|Piso de 2 dormitorios en venta, 172.000 €, rebajado desde 185.000 €
ES|rent|860|EUR|apartment|42|1|Apartamento de 1 dormitorio en alquiler, 42 m², 860 € al mes, agua incluida
ES|sale|1090000|EUR|house|390|6|Villa en venta de 6 dormitorios, 390 m² construidos, 1.090.000 €
BR|sale|417000|BRL|apartment|67|2|Apartamento de 2 quartos à venda, 67 m², R$ 417.000, condomínio de R$ 540 por mês
BR|rent|2250|BRL|apartment|60|2|Apartamento de 2 quartos para alugar, 60 m², R$ 2.250 por mês, condomínio de R$ 480
BR|sale|890000|BRL|house|168|3|Casa de 3 quartos à venda, 168 m² construídos, terreno de 250 m², R$ 890.000
BR|sale|99000|BRL|land|360|-|Terreno à venda de 360 m², R$ 99.000, IPTU de R$ 300 por ano
BR|rent|2900|BRL|house|-|3|Casa de 3 quartos para alugar, R$ 2.900 por mês, caução de R$ 8.700
BR|temporary|390|BRL|house|-|3|Casa de 3 quartos para temporada, R$ 390 por noite, taxa de limpeza de R$ 180
BR|sale|1240000|BRL|commercial|190|-|Loja comercial à venda, 190 m², R$ 1.240.000, alugada por R$ 7.000 por mês
BR|rent|3700|BRL|office|58|-|Escritório para alugar, 58 m², R$ 3.700 por mês, condomínio de R$ 990
BR|sale|248000|BRL|apartment|-|2|Apartamentos de 2 quartos à venda, de R$ 248.000 a R$ 291.000
BR|sale|735000|BRL|house|-|3|Sobrado de 3 quartos à venda, R$ 735.000, aceita financiamento, entrada de R$ 147.000
UAE|sale|1840000|AED|apartment|109.63|2|2 bedroom apartment for sale, 1,180 sq ft, AED 1,840,000, service charge AED 16,900 yearly
UAE|rent|-|-|apartment|-|1|1 bedroom apartment for rent, AED 82,000 yearly, security deposit AED 4,100
UAE|sale|6100000|AED|house|353.03|4|4 bedroom villa for sale, 3,800 sq ft built up, 5,000 sq ft plot, AED 6,100,000
UAE|rent|14000|AED|house|-|3|3 bedroom villa for rent, AED 14,000 monthly, landscaping AED 500
UAE|sale|715000|AED|apartment|-|-|Studio apartment for sale, AED 715,000, currently rented for AED 50,000 yearly
UAE|temporary|520|AED|apartment|-|1|1 bedroom apartment, holiday let, AED 520 per night
UAE|rent|-|-|commercial|185.81|-|Commercial shop for rent, 2,000 sq ft, AED 330,000 yearly
UAE|sale|3250000|AED|house|-|3|3 bedroom townhouse for sale, AED 3,250,000, handover payment AED 1,300,000
UAE|sale|1380000|AED|apartment|-|1|1 bedroom apartments for sale, from AED 1,380,000 to AED 1,620,000
UK|sale|368000|GBP|house|94.76|3|3 bedroom house for sale, 1,020 sq ft, £368,000, council tax £1,880 a year
UK|rent|1520|GBP|apartment|-|2|2 bedroom flat to rent, £1,520 per month, holding deposit £350
UK|sale|289000|GBP|apartment|58.53|2|2 bedroom flat for sale, 630 sq ft, £289,000, service charge £1,560 a year
UK|sale|1320000|GBP|house|-|5|5 bedroom house for sale, guide price £1,320,000, garden flat with own entrance
UK|rent|2750|GBP|house|-|4|4 bedroom house to rent, £2,750 per month, gardener included
UK|rent|-|-|apartment|-|1|1 bedroom flat to rent, £315 per week, deposit £1,575
UK|sale|135000|GBP|land|-|-|Plot for sale, £135,000, full planning
UK|temporary|140|GBP|house|-|2|2 bedroom cottage, holiday let, £140 per night
UK|rent|1650|GBP|office|74.32|-|Office to rent, 800 sq ft, £1,650 per month, service charge £210 per month
UK|sale|400000|GBP|apartment|-|2|2 bedroom flat for sale, £400,000 to £425,000, share of freehold
AR|sale|124000|USD|apartment|62|2|DEPTO EN VENTA\n2 DORMITORIOS\n62 M2\nUSD 124.000\nEXPENSAS $ 112.000\nVILLA CRESPO
AR|rent|640000|ARS|apartment|48|1|DEPTO EN ALQUILER\n1 DORMITORIO\n48 M2\n$ 640.000\nEXPENSAS $ 79.000\nVILLA URQUIZA
MX|sale|3150000|MXN|house|162|3|CASA EN VENTA\n3 RECAMARAS\n162 M2 CONSTRUCCION\n$3,150,000\nVILLAS DEL SOL
MX|rent|18500|MXN|apartment|88|2|DEPARTAMENTO EN RENTA\n2 RECAMARAS\n88 M2\n$18,500 MENSUALES\nMANTENIMIENTO $1,700
ES|sale|236000|EUR|apartment|84|3|PISO EN VENTA\n3 DORMITORIOS\n84 M2\n236.000 €\nCOMUNIDAD 62 €
BR|sale|436000|BRL|apartment|71|3|APARTAMENTO À VENDA\n3 QUARTOS\n71 M2\nR$ 436.000\nCONDOMÍNIO R$ 590
UK|rent|1390|GBP|apartment|60.39|2|FLAT TO RENT\n2 BEDROOMS\n650 SQ FT\n£1,390 PCM\nDEPOSIT £1,603
UAE|sale|1560000|AED|apartment|92.9|1|APARTMENT FOR SALE\n1 BEDROOM\n1,000 SQFT\nAED 1,560,000\nSERVICE CHARGE AED 14,000
US|sale|489000|USD|house|204.39|4|HOUSE FOR SALE\n4 BEDS\n2,200 SQFT\n$489,000\nEST. PAYMENT $3,260/MO
US|rent|1990|USD|apartment|83.61|2|APARTMENT FOR RENT\n2 BEDS\n900 SQFT\n$1,990/MO\nPARKING $100/MO
US|sale|275000|USD|house|-|3|hi all, selling my grandparents' house for sale by owner, 3 bed, asking $275,000, offers welcome, no realtors
AR|sale|153000|USD|house|-|3|hola grupo vendo casa de 3 dormitorios en Villa Giardino, pido USD 153.000, escucho ofertas
MX|rent|13000|MXN|house|-|2|buenas tardes rento casa de 2 recámaras en $13,000 mensuales, pido un mes de depósito
ES|rent|990|EUR|apartment|-|2|hola, alquilo mi piso de 2 dormitorios por 990 € al mes, pido dos meses de fianza
BR|sale|298000|BRL|apartment|-|2|oi gente vendo meu apartamento de 2 quartos por R$ 298.000, condomínio de R$ 390
UK|sale|215000|GBP|apartment|-|2|hi, selling my 2 bed flat, for sale at £215,000, no chain, service charge £110 a month
UAE|rent|9500|AED|apartment|-|1|hi, my 1 bed apartment is for rent, AED 9,500 a month, bills on top about AED 700
AR|rent|1150|USD|apartment|-|3|alquilo depto 3 dormitorios amueblado USD 1.150 por mes, expensas USD 210, mínimo 6 meses
MX|sale|5480000|MXN|house|-|4|vendo casa 4 recámaras, precio $5,480,000, acepto departamento a cuenta
BR|rent|1750|BRL|house|-|2|alugo casa 2 quartos por R$ 1.750 por mês, água e luz à parte, uns R$ 200
US|sale|742000|USD|house|-|4|📍 31 Studio Rd · 4 bd 3 ba · $742,000 · house for sale · Est. $4,790/mo · Lot 0.3 acres
AR|rent|700000|ARS|apartment|55|2|✨ Tu nuevo hogar ✨ alquilo depto 2 dorm 55 m2 en Villa Devoto, $700.000 + $98.000 de expensas
ES|sale|199000|EUR|apartment|73|2|¡Hogar dulce hogar! Piso en venta, 2 hab., 73 m², antes 212.000 €, ahora 199.000 €
BR|sale|505000|BRL|apartment|77|3|Bem-vindo ao seu novo lar: apartamento à venda, 3 quartos, 77 m², R$ 505.000 + cond. R$ 610
UAE|rent|-|-|apartment|78.97|1|850 sqft 1 bed apartment for rent, AED 90k yearly (AED 22.5k x 4 cheques)`,
};
const FIELDS = ['operation', 'price', 'currency', 'type', 'm2', 'beds'] as const;

describe('whole listings, right or empty', () => {
  let filled = 0;
  let wanted = 0;
  it.each(Object.entries(BATCHES))('%s has no wrong value', (_name, batch) => {
    const wrong: string[] = [];
    for (const row of batch.split('\n')) {
      const [market, ...cells] = row.split('|');
      const text = cells.slice(FIELDS.length).join('|').replaceAll('\\n', '\n');
      const l = parseListingTextRegex(text, market);
      const read = [l.operationType, l.priceCents && l.priceCents / 100, l.currency, l.propertyType, l.m2, l.beds];
      FIELDS.forEach((field, i) => {
        const want = cells[i]!;
        const got = read[i] == null ? '-' : String(read[i]);
        if (want !== '-') wanted++;
        if (got === '-') return;
        if (got === want) filled++;
        else wrong.push(`${field}: got ${got}, want ${want} | ${text}`);
      });
    }
    expect(wrong).toEqual([]);
  });

  it('fills in nearly everything', () => {
    expect(filled / wanted).toBeGreaterThan(0.99);
  });
});

describe('portal copy-paste shapes', () => {
  it.each([
    ['123 Maple St, Austin, TX 78704\n$425,000\n3 bd | 2 ba | 1,850 sqft\nHOA $45/mo', 'US', undefined, 425_000],
    ['Modern house $750,000\nEst. payment $4,980/mo', 'US', undefined, 750_000],
    ['Condo at Harbor Point\nAsking $389,000\nHOA dues $420/mo', 'US', undefined, 389_000],
    ['Flat £425,000, service charge £150 per month', 'UK', undefined, 425_000],
    ['2 bed flats to rent\n£1,300 - £1,550 pcm', 'UK', 'rent', 1300],
    ['2 bedroom apartment\nThe Domain\n$1,895 - $2,250 per month', 'US', 'rent', 1895],
    ['Alquilo depto\n$600.000 - $700.000 por mes', 'AR', 'rent', 600_000],
    ['Alquiler pisos 900 € - 1.200 €/mes', 'ES', 'rent', 900],
    ['Alquiler depto $ 600 - 700 mil por mes', 'AR', 'rent', 600_000],
  ])('%s', (text, market, operation, price) => {
    const l = parseListingTextRegex(text, market);
    expect([l.operationType, l.priceCents]).toEqual([operation, price * 100]);
  });

  it.each([
    ['VILLA URQUIZA - Departamento 3 ambientes en venta\nUSD 132.000', 'AR', 'apartment'],
    ['Villa Crespo. Depto 2 amb en alquiler $700.000', 'AR', 'apartment'],
    ['Alquilo 2 ambientes en Villa Crespo', 'AR', undefined],
    ['Villa Devoto\nVenta PH', 'AR', 'ph'],
    ['📍 Casa Amarilla 410\nDepto en venta', 'AR', 'apartment'],
    ['📍 Casa en venta en Pilar', 'AR', 'house'],
    ['VILLA LUGANO\nLocal comercial en venta', 'AR', 'commercial'],
    ['Welcome home! Bright 2 bedroom apartment for rent', 'US', 'apartment'],
    ['Your perfect first home! 2 bed flat for sale', 'UK', 'apartment'],
    ['La casa de tus sueños! Piso en venta en Chamberí', 'ES', 'apartment'],
    ['Holiday home in JBR, 1 bedroom apartment', 'UAE', 'apartment'],
    ['Villa independiente en venta en Jávea', 'ES', 'house'],
    ['5 bedroom villa for sale', 'UAE', 'house'],
  ])('type of %s', (text, market, type) => {
    expect(parseListingTextRegex(text, market).propertyType).toBe(type);
  });

  it.each([
    ['VENTA DEPTO 3 AMB\n📍 Gorriti 4800\nBarrio: Palermo\nUSD 145.000', 'Gorriti 4800', 'Palermo'],
    ['VENTA DEPTO 3 AMB en Palermo, piso alto\n📍 Gorriti 4800', 'Gorriti 4800', 'Palermo'],
    ['📍 88 Ocean Ave, San Diego, CA 92101\nHouse for sale', '88 Ocean Ave, San Diego, CA 92101', undefined],
    ['📍 Palermo\nDirección: Gorriti 4800', 'Gorriti 4800', 'Palermo'],
  ])('address and neighborhood of %s', (text, address, neighborhood) => {
    expect(parseListingTextRegex(text, 'AR')).toMatchObject({ address, neighborhood });
  });
});
