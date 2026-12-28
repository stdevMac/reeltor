import { describe, expect, it } from 'vitest';
import { parseListingTextRegex } from '../../src/scrapers/parse-listing-text';

// text | market | price | currency | operation. "-" is empty, "*" is not checked.
// The rows cover the ways each market writes a price, with the street numbers,
// charges, rates and negations that sit beside it.
const ROWS = String.raw`
House for sale $450,000|US|450000|USD|sale
House for sale. Price: $1.25M|US|1250000|USD|sale
Condo $899k, 2 beds|US|899000|USD|*
Built in 1998. 4 bed home for sale $725,000. HOA $350/mo|US|725000|USD|sale
HOA $350. Home for sale $725,000|US|725000|USD|sale
For rent: 2BR apartment, $2,400/mo, security deposit $2,400|US|2400|USD|rent
Security deposit: $1,000. Rent $2,400 per month|US|2400|USD|rent
Apt for rent at 1420 Elm St $1,850/mo|US|1850|USD|rent
Apt 12B USD 1,850|US|1850|USD|*
Home for sale in Santa Fe, New Mexico. $450,000|US|450000|USD|sale
House in Mexico City for sale $450,000|US|450000|USD|sale
Flat to let £1,200 pcm|UK|1200|GBP|rent
Flat 12 £450,000 for sale|UK|450000|GBP|sale
Offers over £1.5 million. For sale|UK|1500000|GBP|sale
GBP 450,000 freehold|UK|450000|GBP|*
Not for sale. For rent only $1,500/mo|US|1500|USD|rent
Not for rent. For sale $300,000|US|300000|USD|sale
This home isn't for sale, for rent only|US|-|-|rent
Vacation home for sale $300,000|US|300000|USD|sale
Short-term rental in Miami $200|US|200|USD|temporary
No short-term rentals. Apartment for rent $2,000|US|2000|USD|rent
Great rental yield, house for sale $200,000|US|200000|USD|sale
Currently rented at $900 per month. House for sale USD 200,000|US|200000|USD|sale
Ref 884512 USD 350,000|US|350000|USD|*
Lot 5,000 sq ft $120,000|US|120000|USD|*
$500,000 CAD condo for sale|US|500000|CAD|sale
Studio for lease $1,100|US|1100|USD|rent
Departamento en venta en Palermo USD 250.000|AR|250000|USD|sale
Departamento en venta U$S 250.000|AR|250000|USD|sale
Departamento en venta U$S250.000|AR|250000|USD|sale
Departamento en venta US$ 250.000|AR|250000|USD|sale
Departamento en venta U$D 250.000|AR|250000|USD|sale
Departamento en venta U$ 250.000|AR|250000|USD|sale
Departamento en venta USD $ 120.000|AR|120000|USD|sale
Departamento en venta USD$120.000|AR|120000|USD|sale
Precio USD\n250.000 venta|AR|250000|USD|sale
Venta departamento 120.000 USD|AR|120000|USD|sale
Venta departamento 120.000 dólares|AR|120000|USD|sale
Venta USD 120 mil|AR|120000|USD|sale
Venta USD 120k|AR|120000|USD|sale
Venta USD 1,2 millones|AR|1200000|USD|sale
Departamento en venta en Av. Santa Fe 3500, USD 120.000|AR|120000|USD|sale
Departamento en alquiler en Av. Santa Fe 3500, USD 900 por mes|AR|900|USD|rent
Alquiler Av. Santa Fe 3500 USD 900|AR|900|USD|rent
Av. Libertador 14500 USD 1.200|AR|1200|USD|*
Av. Libertador 14500 ARS 850.000 alquiler|AR|850000|ARS|rent
Construido en 2019. USD 900 alquiler|AR|900|USD|rent
Año 2019 USD 185.000 en venta|AR|185000|USD|sale
Cod. 884512 USD 85.000 venta|AR|85000|USD|sale
Alquiler $ 500.000 + expensas $ 90.000|AR|500000|ARS|rent
Alquiler $ 500.000 más expensas USD 100|AR|500000|ARS|rent
Expensas $ 90.000. Alquiler $ 500.000|AR|500000|ARS|rent
Expensas: $ 90.000. Venta USD 120.000|AR|120000|USD|sale
Expensas USD 100. Venta USD 120.000|AR|120000|USD|sale
Sin expensas USD 900 alquiler|AR|900|USD|rent
Venta USD 2.500 el m². Total USD 120.000|AR|120000|USD|sale
Venta USD 120.000 (USD 2.500/m²)|AR|120000|USD|sale
Alquiler temporario en Palermo USD 60|AR|60|USD|temporary
Departamento en alquiler temporario|AR|-|-|temporary
Alquiler temporal en la costa|AR|-|-|temporary
Se alquila por temporada USD 800|AR|800|USD|temporary
Casa en venta, apta alquiler temporario USD 90.000|AR|90000|USD|sale
Venta departamento. Actualmente se alquila a USD 600|AR|-|-|sale
No se vende, se alquila departamento $ 400.000|AR|400000|ARS|rent
No se alquila, se vende USD 90.000|AR|90000|USD|sale
Se vende PH con renta USD 150.000|AR|150000|USD|sale
Dueño vende casa USD 150.000|AR|150000|USD|*
Alquilo depto $ 350.000|AR|350000|ARS|rent
Venta calle Florida 500 $ 90.000.000|AR|90000000|ARS|sale
Venta depto calle México 1200 $ 90.000.000|AR|90000000|ARS|sale
Departamento en venta en Miami $450,000|AR|450000|ARS|sale
Departamento 120.000 USD 3 ambientes|AR|120000|USD|*
Seña USD 500. Precio USD 90.000 venta|AR|90000|USD|sale
Lote en venta 500 m2 USD 45.000|AR|45000|USD|sale
$ 250.000 ARS alquiler|AR|250000|ARS|rent
Piso 3 USD 900|AR|900|USD|*
Depto Av. Santa Fe 3500 USD a consultar|AR|-|-|*
Departamento en venta en Cancún. Precio: USD $250,000|MX|250000|USD|sale
Departamento en venta USD$250,000|MX|250000|USD|sale
Casa en venta $2,500,000 M.N.|MX|2500000|MXN|sale
Depto en renta $15,000 M.N.|MX|15000|MXN|rent
Depto en renta $15,000.00 M.N. mensuales|MX|15000|MXN|rent
Casa en venta $2,500,000 MXN|MX|2500000|MXN|sale
Casa en venta MXN $2,500,000|MX|2500000|MXN|sale
Casa en venta MXN 2,500,000|MX|2500000|MXN|sale
Casa en venta MX$2,500,000|MX|2500000|MXN|sale
Casa en venta $2'500,000|MX|2500000|MXN|sale
Casa en venta $2.5 millones|MX|2500000|MXN|sale
Casa en venta $2.5M|MX|2500000|MXN|sale
Casa en venta $2.5 mdp, Mérida|MX|2500000|MXN|sale
Casa en venta $250,000 dlls|MX|250000|USD|sale
Casa en venta $250,000 dólares|MX|250000|USD|sale
Casa en venta $250,000 USD|MX|250000|USD|sale
Depto en renta $12,000, mantenimiento $1,500|MX|12000|MXN|rent
Mantenimiento $1,500. Depto en renta $12,000|MX|12000|MXN|rent
Av. Insurgentes 1450 $12,000 renta|MX|12000|MXN|rent
Renta de departamento en Polanco $25,000|MX|25000|MXN|rent
Renta vacacional en Tulum $2,500|MX|2500|MXN|temporary
Apartamento à venda R$ 350.000|BR|350000|BRL|sale
Apartamento à venda R$350.000,00|BR|350000|BRL|sale
Apartamento à venda R$ 1.250.000,00|BR|1250000|BRL|sale
Vende-se casa R$ 350 mil|BR|350000|BRL|sale
Vende-se casa R$ 1.250 mil|BR|1250000|BRL|sale
Casa R$ 1,8 milhão à venda|BR|1800000|BRL|sale
Cod. 884512 R$ 350.000|BR|350000|BRL|*
Rua Augusta 1500 R$ 2.800 aluguel|BR|2800|BRL|rent
Aluguel R$ 2.800 + condomínio R$ 900|BR|2800|BRL|rent
Condomínio R$ 900. IPTU R$ 120. Aluguel R$ 2.800|BR|2800|BRL|rent
Venda 350.000 reais|BR|350000|BRL|sale
BRL 350,000 for sale|BR|350000|BRL|sale
Não está à venda, apenas aluguel R$ 2.000|BR|2000|BRL|rent
Não está para alugar, à venda R$ 200.000|BR|200000|BRL|sale
Aluguel por temporada R$ 300|BR|300|BRL|temporary
Aluguel temporário R$ 300|BR|300|BRL|temporary
Desconto no aluguel R$ 2.000|BR|2000|BRL|rent
Apartamento para alugar no Leblon R$ 5.000|BR|5000|BRL|rent
Apartamento à venda, atualmente alugado por R$ 2.000. Preço R$ 400.000|BR|400000|BRL|sale
Apartment for sale AED 1,800,000|UAE|1800000|AED|sale
Apartment for sale 1,800,000 AED|UAE|1800000|AED|sale
Apartment for sale 1.8M AED|UAE|1800000|AED|sale
Built in 2019. AED 1,800 per month|UAE|1800|AED|rent
Built 2019 AED 1,800 per month|UAE|1800|AED|rent
Villa for rent AED 250,000/year, service charge AED 12,000|UAE|-|-|rent
Service charges AED 12,000. For sale AED 2,000,000|UAE|2000000|AED|sale
Dhs 95,000 for rent|UAE|-|-|rent
250,000 AED 2 beds for sale|UAE|250000|AED|sale
Unit 1204 AED 95,000 to rent|UAE|-|-|rent
Piso en venta 250.000 € 3 hab|ES|250000|EUR|sale
Piso en venta €250.000|ES|250000|EUR|sale
Piso en venta EUR 250.000|ES|250000|EUR|sale
Piso en alquiler 1.200 €/mes|ES|1200|EUR|rent
Piso en alquiler calle Mayor 45, 1.200 €|ES|1200|EUR|rent
Piso en venta 250.000 € gastos de comunidad 60 €|ES|250000|EUR|sale
Gastos de comunidad 60 €. Piso en venta 250.000 €|ES|250000|EUR|sale
Piso en venta 3.500 €/m2. 280.000 €|ES|280000|EUR|sale
Departamento en venta S/ 450.000|AR|450000|PEN|sale
Departamento en venta en Bogotá $ 350.000.000|AR|350000000|ARS|sale
Apartamento en venta $ 350.000.000 COP|AR|350000000|COP|sale
Casa en venta en Santiago de Chile $ 150.000.000|AR|150000000|ARS|sale
Casa a la venta USD 95.000|AR|95000|USD|sale
Departamento en arriendo $ 1.800.000 COP|AR|1800000|COP|rent
Venta o alquiler USD 90.000|AR|90000|USD|*
Precio $ 120.000. Reserva USD 500|AR|120000|ARS|*
Casa en venta $2'500,000.00|MX|2500000|MXN|sale
Not available for sale. For rent USD 900|US|900|USD|rent
Casa no disponible para la venta, en alquiler USD 900|AR|900|USD|rent
Apartamento não é para venda. Para alugar R$ 2.000|BR|2000|BRL|rent
Price: USD 250,000 (negotiable)|US|250000|USD|*
Asking $1,250,000 for this home for sale at 45 Oak Ave|US|1250000|USD|sale
3 bed, 2 bath house for sale, $389,900. Taxes $4,200/yr. Built 2004|US|389900|USD|sale
Taxes $4,200/yr. House for sale $389,900|US|389900|USD|sale
Property tax: $4,200. House for sale $389,900|US|389900|USD|sale
Price reduced from $420,000 to $389,900. For sale|US|389900|USD|sale
For sale by owner. 1500 sqft. $250000|US|250000|USD|sale
Rent $1,850 per month; pet fee $300|US|1850|USD|rent
Pet fee $300. Rent $1,850 per month|US|1850|USD|rent
Departamento 3 ambientes 65 m2 USD 145.000|AR|145000|USD|*
Oportunidad! USD 145.000 65 m2|AR|145000|USD|*
Alquiler 2 ambientes $450.000 por mes más $80.000 de expensas|AR|450000|ARS|rent
ABL $ 5.000, expensas $ 80.000, alquiler $ 450.000|AR|450000|ARS|rent
Valor: $ 450.000. Alquiler|AR|450000|ARS|rent
Valor venda R$ 850.000, condomínio R$ 1.200, IPTU R$ 300|BR|850000|BRL|sale
Cond. R$ 1.200. Venda R$ 850.000|BR|850000|BRL|sale
R$ 850 mil, 3 quartos, à venda|BR|850000|BRL|sale
Casa en venta USD 95.000 2 plantas|AR|95000|USD|sale
Villa 4 bedrooms 3,500 sqft AED 4.5M for sale|UAE|4500000|AED|sale
AED 4.5 million 4 beds for sale|UAE|4500000|AED|sale
1BR in Marina 85,000 AED yearly for rent|UAE|-|-|rent
Plot 12 AED 900,000 for sale|UAE|900000|AED|sale
Casa 120 m² $3,500,000 Monterrey venta|MX|3500000|MXN|sale
En venta. Tel 5551234567. $3,500,000|MX|3500000|MXN|sale
En renta, contrato 2024. $18,000 MXN mensual|MX|18000|MXN|rent
En venta o renta $3,500,000|MX|3500000|MXN|*
Rento departamento $9,500|MX|9500|MXN|rent
Se renta cuarto $4,500 pesos|MX|4500|MXN|rent
Retiro 35, 900 USD alquiler|AR|900|USD|rent
Casa en venta en condominio $3,500,000|MX|3500000|MXN|sale
Casa em condomínio R$ 850.000 à venda|BR|850000|BRL|sale
Aluguel com condomínio R$ 2.500|BR|2500|BRL|rent
Casa en barrio cerrado con mantenimiento USD 250.000 en venta|AR|250000|USD|sale
House with low HOA $450,000 for sale|US|450000|USD|sale
Alquilo PH Boedo $ 450.000|AR|450000|ARS|rent
Alquilo 2 amb Belgrano $700000|AR|700000|ARS|rent
Dueño alquila 2 amb Caballito $ 700.000|AR|700000|ARS|*
Monoambiente en Palermo $ 450.000 mensuales|AR|450000|ARS|*
Rento depa en la Roma $18,000 mensuales|MX|18000|MXN|rent
Se vende bodega $4,500,000|MX|4500000|MXN|sale
Oficina en Polanco $45,000 mensuales|MX|45000|MXN|*
Local en Puebla $ 4,500,000|MX|4500000|MXN|*
Se rentan oficinas $45,000|MX|45000|MXN|*
Casa en venta en Houston, Texas $325,000, 3 recámaras|US|325000|USD|sale
Casa en venta en Miami, Florida. 3 recámaras, 2 baños. $450,000|US|450000|USD|sale
Apartamento en renta en Houston $1,450 al mes, 2 recámaras|US|1450|USD|rent
Alquiler depto 2 ambientes México 1200, Monserrat $ 450.000|AR|450000|ARS|rent
Departamento en venta Chile 800, San Telmo $ 90.000.000|AR|90000000|ARS|sale
Departamento en venta Estados Unidos 800, San Telmo $ 90.000.000|AR|90000000|ARS|sale
Departamento en alquiler en Florida, Vicente López. $ 650.000|AR|650000|ARS|rent
House for sale in Toronto C$450,000|US|450000|-|sale
Condo for sale S$1,200,000|US|1200000|-|sale
Flat A$ 500,000 for sale|US|500000|-|sale
Flat NZ$ 500,000 for sale|UK|500000|-|sale
Flat HK$5,000,000 for sale|US|5000000|-|sale
Fianza 2.200 €. Piso en alquiler 1.100 €/mes|ES|1100|EUR|rent
IBI 400 €. Piso en venta 325.000 €|ES|325000|EUR|sale
Exp. $80.000. Alquiler $650.000|AR|650000|ARS|rent
Depto Palermo, Buenos Aires. Precio: USD $ 120.000|AR|120000|USD|*
Built in 2019. AED 1,800 per month|MX|1800|AED|rent
Casa en venta $4,350,000 MXN\n4 recámaras|MX|4350000|MXN|sale
Depto en renta $15,000 M.N.\n2 recámaras|MX|15000|MXN|rent
Casa en venta $250,000 USD\n3 dormitorios|AR|250000|USD|sale
Apartment AED\n1,800,000\n2 beds for sale|UAE|1800000|AED|sale
House for sale $450,000|AR|450000|-|sale
Apartment for rent, 2 bedrooms $900|MX|900|-|rent
Apartment for rent, 2 bedrooms US$900|MX|900|USD|rent
Loft $ 450.000|AR|450000|ARS|*
Casa en venta $ 450.000|BR|450000|-|sale
Piso en venta $ 450.000|ES|450000|-|sale
Flat for sale $450,000|UK|450000|-|sale
Apartment for sale $450,000|UAE|450000|-|sale
Casa en venta $ 450.000||450000|-|sale
House for sale $450,000||450000|-|sale
House for sale US$450,000||450000|USD|sale
Casa en venta en CDMX $4,500,000|US|4500000|USD|sale
Casa en venta en Buenos Aires $ 90.000.000|MX|90000000|MXN|sale
Casa en venta en New York $450,000|MX|450000|MXN|sale
Expensas $ 90.000|AR|-|-|*
Condomínio R$ 900|BR|-|-|*
Casa en condominio: $3,500,000, seña $50,000|MX|3500000|MXN|*
Casa en condominio $15,000 mensuales, depósito $15,000|MX|15000|MXN|*
Low HOA of $250/mo. House for sale $450,000|US|450000|USD|sale
With HOA $250 per month. House for sale $450,000|US|450000|USD|sale
Con expensas $ 90.000 mensuales. Departamento en venta USD 120.000|AR|120000|USD|sale
Alquiler en Palermo expensas $ 90.000, alquiler $ 500.000|AR|500000|ARS|rent
Depto en renta mantenimiento $1,500, renta $12,000|MX|12000|MXN|rent
Enganche $500,000. Casa en venta $3,500,000|MX|3500000|MXN|sale
Predial $4,000. Casa en venta $3,500,000|MX|3500000|MXN|sale
Down payment $90,000. House for sale $450,000|US|450000|USD|sale
Ground rent £250. Flat for sale £450,000|UK|450000|GBP|sale
Council tax £1,500. Flat to let £1,200 pcm|UK|1200|GBP|rent
Deposit: £1,400. Flat to let £1,200 pcm|UK|1200|GBP|rent
Caução R$ 5.000. Aluguel R$ 2.500|BR|2500|BRL|rent
Seña $ 100.000 y alquiler $ 500.000|AR|500000|ARS|*
Casa sin mantenimiento $3,500,000 en venta|MX|3500000|MXN|sale
Apartamento sem condomínio R$ 350.000 à venda|BR|350000|BRL|sale
House, no HOA $450,000 for sale|US|450000|USD|sale
Piso en comunidad 250.000 € en venta|ES|250000|EUR|sale
Casa en venta, precio en USD\n3 dormitorios|AR|-|-|sale
850.000 pesos|AR|850000|ARS|*
Alquiler 850.000 pesos|AR|850000|ARS|rent
Alquiler. Precio: 850 mil pesos|AR|850000|ARS|rent
Alquiler 850 mil pesos por mes, expensas 80 mil pesos|AR|850000|ARS|rent
Expensas 80 mil pesos. Alquiler 850 mil pesos|AR|850000|ARS|rent
Expensas: 80 mil pesos. Venta 120 mil dólares|AR|120000|USD|sale
Alquiler $ 850.000, seña 100 mil pesos|AR|850000|ARS|rent
Alquiler $ 850.000. Descuento de 20.000 pesos por pago adelantado|AR|850000|ARS|rent
Alquiler 850.000 Pesos.\n2 ambientes|AR|850000|ARS|rent
Alquiler en pesos 2 ambientes $ 500.000|AR|500000|ARS|rent
Venta USD 120.000 o su equivalente en pesos 3 ambientes|AR|120000|USD|sale
Av. Santa Fe 3500, 850.000 pesos alquiler|AR|850000|ARS|*
Apartment for rent 850,000 pesos|AR|850000|ARS|rent
Casa en venta 4 millones de pesos|MX|4000000|MXN|sale
Casa en venta en 4.5 millones de pesos|MX|4500000|MXN|sale
Casa en venta 4,500,000 pesos M.N.|MX|4500000|MXN|sale
Depto en renta 12 mil pesos, mantenimiento 1,500 pesos|MX|12000|MXN|rent
Mantenimiento 1,500 pesos. Depto en renta 12 mil pesos|MX|12000|MXN|rent
Casa en venta 4 millones de pesos|US|4000000|-|sale
Casa en venta $4,000,000 pesos|US|4000000|-|sale
Casa en venta 4 millones de pesos|ES|4000000|-|sale
Casa en venta 4 millones de pesos||4000000|-|sale
Casa en venta 4 millones de pesos mexicanos|US|4000000|MXN|sale
Casa en venta 350 millones de pesos colombianos|MX|350000000|COP|sale
Casa en venta 150 millones de pesos chilenos|AR|150000000|CLP|sale
Venta 120 mil dólares|AR|120000|USD|sale
Venta 1,2 millones de dólares|AR|1200000|USD|sale
Apartamento à venda por 850 mil reais, condomínio 900 reais|BR|850000|BRL|sale
Condomínio 900 reais. Aluguel 2.500 reais|BR|2500|BRL|rent
Casa à venda 1,2 milhão de reais|BR|1200000|BRL|sale
Chalet en venta 1,2 millones de euros|ES|1200000|EUR|sale
Piso en alquiler 1.100 euros al mes, fianza 2.200 euros|ES|1100|EUR|rent
Fianza 2.200 euros. Piso en alquiler 1.100 euros al mes|ES|1100|EUR|rent
Piso en alquiler en Usera\nFianza: 2.200 €\n1.100 €/mes\n3 hab, 1 baño|ES|1100|EUR|rent
Piso en venta\nGastos de comunidad: 120 €\n190.000 €|ES|190000|EUR|sale
Piso en venta\nIBI: 300 €\n190.000 €|ES|190000|EUR|sale
Apartment for sale\nService charge: 15,000 AED\n1,200,000 AED|UAE|1200000|AED|sale
Departamento en venta\nExpensas: 150 USD\n120.000 USD|AR|120000|USD|sale
Casa en venta en Mérida\n$2.3 MDP\n3 recámaras, 2 baños|MX|2300000|MXN|sale
Condo for sale in Miami\n$1.2MM|US|1200000|USD|sale
Casa à venda R$ 2.3MM|BR|2300000|BRL|sale
Villa for sale AED 1.75 Mn|UAE|1750000|AED|sale
Casa en venta $2,500,000 MN|MX|2500000|MXN|sale
Depto en renta $15,000 MN|MX|15000|MXN|rent
Casa en venta $2.3 kk|MX|-|-|sale
Condomínio mensal R$ 900\nAluguel R$ 3.500|BR|3500|BRL|rent
Expensas aproximadas $ 90.000\nAlquiler $ 700.000|AR|700000|ARS|rent
Expensas mensuales USD 90\nPrecio USD 120.000|AR|120000|USD|*
Expensas: aprox. $ 90.000\nAlquiler $ 700.000|AR|700000|ARS|rent
Anticipo USD 10.000 y 36 cuotas de USD 700\nPrecio total USD 35.200|AR|35200|USD|*
Entrada R$ 80.000 + 36 parcelas de R$ 2.500\nValor total R$ 450.000|BR|450000|BRL|*
Apartado $20,000. Precio $1,950,000|MX|1950000|MXN|*
Price reduced $20,000! Now $480,000|US|480000|USD|*
Rebajado de 320.000 € a 295.000 €|ES|295000|EUR|*
Antes 320.000 €, ahora 295.000 €|ES|295000|EUR|*
Was $525,000, now $499,000|US|499000|USD|*
De R$ 900.000 por R$ 820.000|BR|820000|BRL|*
Studio to let in Camden\n£350 pw (£1,517 pcm)\n28 sqm|UK|1517|GBP|rent
Maisonette to rent in Hackney\n£507 per week / £2,200 per calendar month|UK|2200|GBP|rent
Flat to rent £2,200 per calendar month (£507 per week)|UK|2200|GBP|rent
Studio to let £350 pw|UK|-|-|rent
Flat to let £900 pcm bills included|UK|900|GBP|rent
Alquiler $ 500.000 expensas incluidas|AR|500000|ARS|rent
Aluguel R$ 2.500 condomínio incluso|BR|2500|BRL|rent
House for rent\n$4,917 security deposit\n$4,250/mo|US|4250|USD|rent
Bedrooms\n3\nHouse for sale\n$450,000|US|450000|USD|sale
Casa en venta. Precio $3,500,000 / 190,000 USD|MX|3500000|MXN|sale
Depto en venta USD 120.000 ($ 150.000.000)|AR|120000|USD|sale
Casa en venta USD 120.000. Amarre 5.000 USD|AR|120000|USD|sale
Apartments for sale from AED 1.2M to AED 2.5M|UAE|1200000|AED|sale
Venta USD 90.000. Alquiler USD 700 por mes|AR|90000|USD|sale
House for sale $450,000, mortgage $2,100 per month|US|450000|USD|sale
Casa a la venta ~$ 95.000.000~ $ 90.000.000|AR|90000000|ARS|sale
Price $450,000. Valor catastral $90,000|US|450000|USD|*
Venta 85.000 u$s|AR|85000|USD|sale
Venta u$s 85.000|AR|85000|USD|sale
Venta depto 85000 usd|AR|85000|USD|sale
Precio: 120 mil dólares, venta|AR|120000|USD|sale
Alquiler $ 450 mil|AR|450000|ARS|rent
Alquiler $ 1,2 M|AR|1200000|ARS|rent
Alquiler ARS 450.000|US|450000|ARS|rent
Alquiler AR$ 450.000|US|450000|ARS|rent
Alquiler 450.000 pesos argentinos|US|450000|ARS|rent
Venta 2,500,000 pesos mexicanos|US|2500000|MXN|sale
Departamento en venta S/. 450,000|US|450000|PEN|sale
Casa en venta 350.000.000 COP|MX|350000000|COP|sale
Casa en venta UYU 9.000.000|AR|9000000|UYU|sale
Casa en venta CLP 150.000.000|AR|150000000|CLP|sale
Apartamento à venda 850 mil reais|BR|850000|BRL|sale
Casa à venda R$1,2 mi|BR|1200000|BRL|sale
Casa à venda por R$ 1.200.000|US|1200000|BRL|sale
Flat for sale £450k|US|450000|GBP|sale
Villa for sale 4,500,000 dirhams|UAE|4500000|AED|sale
Chalet en venta 1.250.000,00 €|ES|1250000|EUR|sale
Precio 325.000€ venta|ES|325000|EUR|sale
Rebajado de 350.000 € a 325.000 €. En venta|ES|325000|EUR|sale
`
  .trim()
  .split('\n')
  .map((row) => row.split('|') as [string, string, string, string, string]);

// Every way to write a price, in every sentence a market puts it in.
const PRICES: Record<string, Array<[written: string, price: number, currency?: string]>> = {
  AR: [
    ['USD 125.000', 125000, 'USD'],
    ['U$S 125.000', 125000, 'USD'],
    ['US$125.000', 125000, 'USD'],
    ['125.000 dólares', 125000, 'USD'],
    ['USD 125k', 125000, 'USD'],
    ['$ 95.000.000', 95000000, 'ARS'],
    ['$95000000', 95000000, 'ARS'],
    ['ARS 95.000.000', 95000000, 'ARS'],
    ['$ 95 millones', 95000000, 'ARS'],
    ['95 millones de pesos', 95000000, 'ARS'],
  ],
  MX: [
    ['$2,500,000', 2500000, 'MXN'],
    ['$2,500,000.00 M.N.', 2500000, 'MXN'],
    ['MXN 2,500,000', 2500000, 'MXN'],
    ['$2.5 millones', 2500000, 'MXN'],
    ['2,500,000 pesos', 2500000, 'MXN'],
    ['USD $250,000', 250000, 'USD'],
    ['$250,000 USD', 250000, 'USD'],
    ['$250,000 dlls', 250000, 'USD'],
  ],
  US: [
    ['$450,000', 450000, 'USD'],
    ['$450k', 450000, 'USD'],
    ['US$ 450,000', 450000, 'USD'],
    ['C$450,000', 450000],
  ],
  BR: [
    ['R$ 850.000', 850000, 'BRL'],
    ['R$ 850.000,00', 850000, 'BRL'],
    ['R$ 850 mil', 850000, 'BRL'],
    ['850.000 reais', 850000, 'BRL'],
  ],
  ES: [
    ['325.000 €', 325000, 'EUR'],
    ['€ 325.000', 325000, 'EUR'],
    ['325.000 euros', 325000, 'EUR'],
  ],
  UAE: [
    ['AED 1,850,000', 1850000, 'AED'],
    ['1,850,000 AED', 1850000, 'AED'],
    ['AED 1.85M', 1850000, 'AED'],
  ],
};
const SPANISH_FRAMES = [
  'Venta departamento en Av. Santa Fe 3500, {}. 3 ambientes, 65 m2',
  'Casa en venta en calle Chile 1200: {}\n4 dormitorios\nCochera',
  '2 dormitorios, 1 baño, 58 m²\nPrecio de venta: {}\nExpensas: $ 90.000',
  'Expensas $ 90.000. Departamento en venta {} año 2015',
];
const FRAMES: Record<string, string[]> = {
  AR: SPANISH_FRAMES,
  MX: [
    'Casa en venta en condominio {}, 3 recámaras',
    'Se vende departamento, Av. Insurgentes 1450. {}\n2 recámaras, 2.5 baños',
    'Mantenimiento: $1,800. Casa en venta en Houston 45, col. Nápoles. {}',
    'En venta {} negociable, 120 m2, enganche $100,000',
  ],
  US: [
    'House for sale in New Mexico, built 1998. {}. 3 beds',
    'HOA $350/mo. Home for sale at 1420 Elm St: {}',
    'Casa en venta en Houston, 3 recámaras. {}',
    'For sale by owner {} | 2.5 baths | 1,850 sqft | taxes $4,200',
  ],
  BR: [
    'Casa em condomínio {} à venda, 3 quartos',
    'Condomínio R$ 900. IPTU R$ 120. Apartamento à venda {}',
    'Vende-se na Rua Augusta 1500 {}\n2 vagas',
    'À venda: {}, 98 m², caução R$ 5.000',
  ],
  ES: [
    'Piso en venta {} 3 habitaciones',
    'Gastos de comunidad 60 €. IBI 400 €. Piso en venta: {}',
    'En venta calle Mayor 45, 3º. {}\n95 m²',
  ],
  UAE: [
    'Apartment for sale {} 2 beds',
    'Service charge AED 18,000. Unit 1204 for sale. {}',
    'For sale, built 2019, {}\n3 bedrooms',
  ],
};
const GENERATED = Object.entries(PRICES).flatMap(([market, prices]) =>
  FRAMES[market]!.flatMap((frame) =>
    prices.map(([written, price, currency]): [string, string, string, string, string] => [
      frame.replace('{}', written),
      market,
      String(price),
      currency ?? '-',
      'sale',
    ]),
  ),
);

describe('pasted listing phrases', () => {
  it.each([...ROWS, ...GENERATED])('%s (%s) is %s %s %s', (raw, market, price, currency, operation) => {
    const listing = parseListingTextRegex(raw.replaceAll('\\n', '\n'), market);
    const found = {
      price: listing.priceCents == null ? '-' : String(listing.priceCents / 100),
      currency: listing.currency ?? '-',
      operation: listing.operationType ?? '-',
    };
    if (price !== '*') expect(found.price).toBe(price);
    if (currency !== '*') expect(found.currency).toBe(currency);
    if (operation !== '*') expect(found.operation).toBe(operation);
  });
});

describe('places with an abbreviated word', () => {
  it.each([
    ['House for sale in St. Augustine, FL', 'St. Augustine'],
    ['House for sale in Ft. Lauderdale', 'Ft. Lauderdale'],
    ['Condo for rent in Port St. Lucie, FL', 'Port St. Lucie'],
    ['House for sale in Mt Pleasant. Great schools', 'Mt Pleasant'],
    ['Casa en venta en Cd. Juárez, Chihuahua', 'Cd. Juárez'],
    ['Depto en venta en Col. Roma Norte, CDMX', 'Col. Roma Norte'],
    ['Depto en renta en Col. del Valle', 'Col. del Valle'],
    ['Casa en venta en Fracc. Las Américas, Mérida', 'Fracc. Las Américas'],
    ['Casa en venta en Sta. Teresita. Muy luminosa', 'Sta. Teresita'],
    ['Apartamento à venda em Jd. Paulista, São Paulo', 'Jd. Paulista'],
    ['Depto en venta en Palermo. Muy luminoso', 'Palermo'],
    // A street, or cut short: better empty than "Dr".
    ['Depto en venta en Dr. Tomás de Anchorena 550', undefined],
    ['House for sale in St.', undefined],
  ])('%s', (text, neighborhood) => {
    expect(parseListingTextRegex(`${text}\n$500,000`).neighborhood).toBe(neighborhood);
  });
});
