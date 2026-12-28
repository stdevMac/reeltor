/**
 * The street of a pasted ad that has no "Address:" in front of it: "Thames 1500",
 * "Av. Corrientes 1500, piso 3", "Welcome to 12 Oak St, Austin!", "Rua Augusta, 1500".
 *
 * A street that says so ("Av.", "St") counts anywhere in the ad. A bare "Name 1500" also
 * looks like a price, a size or a building, so it needs a line of its own and no word of
 * ads in it. Anything less certain is left to the agent: a wrong street is worse than none.
 */

const S = '[^\\S\\n]';

/** Matches in capitals or not, for patterns where other capitals matter. */
const anyCase = (words: string) => words.replace(/(?<!\\)[a-záéíóúçãñ]/g, (l) => `[${l}${l.toUpperCase()}]`);

// ── Flats and floors ────────────────────────────────────────────────────────

const UNIT_WORD = anyCase(
  'piso|pso|dpto|depto|dto|departamento|uf|apto|apartamento|apartment|apt|ap|unidad|unit|flat|suite|local|oficina|of|bloco|bl|torre|casa|sala|puerta|interior|int|loja|conjunto|conj|cj|cobertura|cob|portal|escalera|esc|planta|bajo',
);
const COUNTED_IN_UNITS =
  '(?:dorm|dts?(?!\\p{L})|amb|quarto|qto|qts?(?!\\p{L})|su[íi]te|habitac|rec[áa]m|ba[ñn]|banh|vaga|bed|bath|br(?!\\p{L})|m[²2]|andar|piso|planta|min|cuadra|de(?!\\p{L}))';
const ORDINAL = `(?:\\d{1,2}(?:[º°]|${anyCase('er|ro|do|da|to|ta|mo|no|vo|ª')}|(?:st|nd|rd|th))|${anyCase('primer|segundo|tercer|cuarto|quinto|sexto|séptimo|octavo|noveno|décimo')})`;
/** "5to piso", "12º andar", "2do piso B", but not "3° piso por ascensor". */
const NTH_FLOOR = `${ORDINAL}${S}*(?:${anyCase('piso|andar|floor')})(?!\\p{L})(?:${S}+["“']?[A-Z](?![\\p{L}\\d])["”']?|(?=${S}*(?:[,.;)|·•-]|$)))`;
/** "piso 3", "Depto 302", "Apt 4B", "7°A", '2º "A"', "3º Izquierda", "PB", "#204", but not "Depto 3 ambientes". */
const UNIT =
  `(?:${NTH_FLOOR}|(?:${UNIT_WORD})(?:\\.${S}*|${S}+|(?=\\d))(?:[nN][º°]${S}*|#)?(?:\\d{1,5}[º°]?(?:${S}?-?[a-zA-Z])?|["“']?\\p{Lu}[-\\d]{0,4}["”']?)|` +
  `\\d{1,2}(?:[º°]${S}*|${S}+)(?:${anyCase('izquierda|izqda|izda|izq|derecha|dcha|dto|centro')}|["“'”]?\\p{Lu})["”']?\\.?|\\d{1,2}[º°](?:,?${S}*\\d{1,2}[ªº]|${S}+\\d{1,3}(?!\\d|[.,]\\d))?|\\d{1,2}(?:${anyCase('er|ro|do|to|mo|no|vo')})(?:${S}*["“']?[A-Z]["”']?)?|\\d{1,2}[A-K]|[pP][bB]|#${S}*\\w{1,5})` +
  `(?![\\p{L}\\d]|${S}*(?:${COUNTED_IN_UNITS}))`;
const UNITS = `(?:[,/ \\t-]{1,4}${UNIT}){1,3}`;
const UNIT_PIECE = new RegExp(`^(?:${UNIT})(?:[, \\t-]{1,4}${UNIT}){0,2}$`, 'u');

// ── English: the door comes first ───────────────────────────────────────────

const EN_SUFFIXES = [
  ['street', 'st'], ['avenue', 'ave', 'av'], ['road', 'rd'], ['lane', 'ln'], ['boulevard', 'blvd'], ['parkway', 'pkwy'],
  ['highway', 'hwy'], ['crescent', 'cres'], ['mews'],
];
/** These name parts of a home as well: "1 Rooftop Terrace", "4 Tennis Courts", "10 minute drive". */
const EN_LOOSE_SUFFIXES = [
  ['drive', 'dr'], ['court', 'ct'], ['place', 'pl'], ['terrace', 'ter'], ['circle', 'cir'], ['trail', 'trl'],
  ['square', 'sq'], ['close'], ['gardens', 'gdns'], ['grove'], ['row'], ['loop'],
];
/** Too common as other words: only with the line or the place behind them. */
const EN_LAST_WORDS = ['way', 'hill', 'view', 'rise', 'approach', 'walk', 'run', 'cove', 'pass', 'ridge', 'vale', 'quay', 'wharf', 'path', 'bend', 'crossing'];
const CAPITAL = "(?:\\p{Lu}[\\p{L}'’.]*|\\d{1,3}(?:st|nd|rd|th|ST|ND|RD|TH))";
const EN_DOOR = '\\d{1,6}(?:-\\d{1,4})?(?:[a-rt-zA-RT-Z](?!\\p{L}))?';
const EN_END = `(?!\\p{L})\\.?(?:${S}+(?:N|S|E|W|NE|NW|SE|SW)(?!\\p{L}))?`;
const suffixes = (groups: string[][]) => anyCase(groups.flat().join('|'));
/** "12 Oak St", "1420 N. Elm Street", "221B Baker St", "350 5th Ave". */
const ENGLISH_STREET = new RegExp(`^${EN_DOOR}${S}+(?:${CAPITAL}${S}+){1,4}(?:${suffixes(EN_SUFFIXES)})${EN_END}`, 'u');
const ENGLISH_LOOSE = new RegExp(`^${EN_DOOR}${S}+(?:${CAPITAL}${S}+){1,4}(?:${suffixes(EN_LOOSE_SUFFIXES)})${EN_END}`, 'u');
const ENGLISH_LAST = new RegExp(`^${EN_DOOR}${S}+(?:${CAPITAL}${S}+){1,4}(?:${anyCase(EN_LAST_WORDS.join('|'))})(?=${S}*(?:$|[,!]|\\.(?:${S}|$)))`, 'u');
/** "4402 Highway 71 West", "850 County Road 12" */
const ENGLISH_HIGHWAY = new RegExp(
  `^\\d{2,6}${S}+(?:(?:Old|US|State|N|S|E|W)\\.?${S}+)?(?:${anyCase('highway|hwy|route|rte|county road|state road|fm')})\\.?${S}+\\d{1,4}(?![\\d.,]*\\d)(?:${S}+(?:North|South|East|West|N|S|E|W)(?!\\p{L}))?`,
  'u',
);
/** "12 oak st", typed on a phone. */
const ENGLISH_LOWERCASE = new RegExp(`^\\d{1,6}${S}+(?:(?:\\p{Ll}{2,}|[nsew]|\\d{1,3}(?:st|nd|rd|th))${S}+){1,3}(?:st|street|ave|avenue|rd|road|ln|lane|blvd|dr|ct)(?!\\p{L})\\.?`, 'u');
/** Any name, once a ZIP, a postcode or a state ends the line: "8 Wright Way, Bear, DE 19701". */
const WITH_POSTCODE = new RegExp(
  `^(${EN_DOOR}${S}+${CAPITAL}(?:${S}+${CAPITAL}){0,4})(?:${UNITS})?,?${S}(?!(?:in|at|near|for|with|by|on)${S})[^\\d$€£!?]{0,50}(?:(?<=,${S}*)[A-Z]{2}(?:${S}+\\d{5}(?:-\\d{4})?)?|${S}\\d{5}|[A-Z]{1,2}\\d[A-Z\\d]?${S}+\\d[A-Z]{2})$`,
  'u',
);
const NOT_A_NAME = /(?<!\p{L})(?:bed(?:room)?s?|bath(?:room)?s?|cars?|mins?|minutes?|hours?|miles?|blocks?|stor(?:y|ies|eys?)|sqft|feet|units?|homes?|apartments?|residences?|routes?|spaces?|famil(?:y|ies)|acres?|br|ba|offices?|shops?|stops?|yards?|rooms|villas|studios?|plots?|degrees?|months?|doors?|plus|heated|finished|sf|sea|ocean|panoramic|(?:water|river|lake|city|mountain|golf|pool|park|khalifa|marina|partial|open|full)[^\S\n]+view|on|from|near|at)(?!\p{L})/iu;
/** "3 Level Townhome in Arlington, VA", "1950 Colonial in Boston, MA" */
const HEADLINE =
  /(?<!\p{L})(?:levels?|construction|colonial|\p{L}*plex|bdrms?|bd|bedroomed|condos?|townho\p{L}+|house|terraced?|craftsman|ranch|victorian|penthouse|loft|bungalow|cottage|lots?|investment|property|luxury|built?d?|family|multi-?family|community|lease|rental|revival|tudor|brownstone|farmhouse|modern|detached|semi|tower|suites?|car|unit)(?!\p{L})/iu;
const PART_OF_HOME =
  /(?<!\p{L})(?:br|ba|ft|km|bedroomed|acres?|years?|rooms?|stars?|private|double|single|large|small|big|hr|level|tennis|basketball|pickleball|squash|padel|paddle|badminton|volleyball|sports?|food|rooftop|roof|covered|uncovered|communal|shared|enclosed|landscaped|walled|paved|decked|sunny|facing|parking|playground|swimming|garage|patio|balcony|full|half|front|rear|back|separate|quiet|new|wraparound|beautiful|mature|huge|lovely|gated|minute)(?!\p{L})/iu;
/** "Flat 4, 12 Cromwell Road" */
const FLAT_NO = '(?:\\d\\w{0,4}|[a-zA-Z]-?\\d{0,4})(?!\\w)';
/** Also "Apartment 8, The Maltings, 14 Park Road". */
const FLAT_FIRST = new RegExp(
  `^(?:${anyCase('flat|apartment|apt\\.?|unit|suite')})${S}+${FLAT_NO}(?:,${S}*(?:\\p{Lu}[\\p{L}'’]*(?:${S}+\\p{Lu}[\\p{L}'’]*){0,3},${S}*)?|${S}+(?=\\d))(?=\\d)`,
  'u',
);

// ── Spanish and Portuguese: the door comes last ─────────────────────────────

const CLEAR_KINDS = [
  'avenida', 'avda\\.?', 'av\\.?', 'calle', 'c/', 'cl\\.', 'carrera', 'cra\\.?', 'rua', 'r\\.', 'alameda', 'al\\.', 'travessa',
  'trav\\.?', 'travesía', 'estrada', 'estr\\.?', 'rodovia', 'rod\\.', 'pasaje', 'pje\\.?', 'boulevard', 'blvd\\.?', 'bv\\.?',
  'calzada', 'calz\\.?', 'diagonal', 'carretera', 'ctra\\.?', 'callejón', 'callejon', 'carrer', 'passeig', 'gran vía', 'gran via',
];
/** Also a square, a gated community or a way to somewhere: "Plaza de garaje 1", "Privada con vigilancia 24 h". */
const LOOSE_KINDS = [
  'plaza', 'pza\\.?', 'plza\\.?', 'praça', 'praca', 'pça\\.?', 'largo', 'privada', 'cerrada', 'cda\\.', 'paseo', 'camino', 'ronda',
  'ruta', 'autopista', 'eje',
];
const CLEAR = `(?:${CLEAR_KINDS.map(anyCase).join('|')})`;
const KIND = `(?:${[...CLEAR_KINDS, ...LOOSE_KINDS].map(anyCase).join('|')})`;
const IS_CLEAR = new RegExp(`^${CLEAR}(?!\\p{L})`, 'u');
const LINK = `(?:${anyCase('de|del|la|las|los|el|da|do|dos|das|e|y')})(?!\\p{L})`;
/** "Corrientes", "Gral.", "T-55" */
const SHORT = anyCase(
  'gral|gen|cnel|cel|tte|ten|cap|cdte|cmte|cdor|alte|alm|brig|mcal|mal|sgto|pte|pdte|pres|gob|gdor|int|dr|dra|ing|eng|arq|lic|prof|mons|pbro|pe|sta|sto|sra|sr|hno|hnos|des|dep|min|vdor|vda',
);
// A full stop after any other word ends the sentence.
const PROPER = `(?:(?=\\p{Lu})(?:${SHORT})\\.|\\p{Lu}[\\p{L}'’]+(?!\\p{L})|\\p{Lu}\\.|\\p{Lu}-?\\d{1,3}(?!\\d))`;
const NO = `(?:[nN]\\.?[º°]\\.?|[nN][oO]\\.?|[nN]\\.?(?=${S}*\\d)|${anyCase('nro\\.?|núm\\.?|num\\.?|número|numero|km\\.?')}|#)`;
/** What stands between name and door: a space, a comma, "n°", "al". */
const TO_DOOR = `(?:,?${S}*${NO}${S}*|,?${S}+(?:al${S}+(?=\\d{3}))?|,(?=\\d))`;
const DOOR = '(?:\\d{1,2}\\.\\d{3}|\\d{1,5})(?![\\d.,]*\\d)(?!m[²2]|h(?!\\p{L})|\\p{L}{2})(?:(?!m(?!\\p{L})|[xX×][^\\S\\n]*\\d)[a-zA-Z](?!\\p{L}))?' +
  // "24-26", "1450/52", "180/702"
  `(?:(?:[/-]|${S}/${S})\\d{1,4}(?![\\d.,]*\\d)(?!${S}*(?:${COUNTED_IN_UNITS}|\\p{Ll})))?`;
const NAME = `(?:${LINK}${S}+){0,2}(?:${PROPER}|\\d{1,3}(?!\\d))(?:${S}+(?:${PROPER}|${LINK}|\\d{1,3}(?!\\d))){0,5}`;
/** "Av. Corrientes 1500", "Calle 12 n° 450", "Rua Augusta, 1500", "Rua 3100, 180". */
const NAMED_STREET = new RegExp(`^(?:${anyCase('gran vía')}${TO_DOOR}|${KIND}(?!\\p{L})${S}*(?:${NAME}?${TO_DOOR}|\\d{4},${S}*(?:${NO}${S}*)?))(?:${DOOR})`, 'u');
/** "av corrientes 1500", typed on a phone: only with nothing behind the door. */
const LOWERCASE_STREET = new RegExp(
  `^${CLEAR}${S}+(?:\\p{L}{2,}${S}+){0,3}\\p{Ll}{3,}(?:${S}+(?:al${S}+)?\\d{3,5}|(?:,${S}*(?:${NO})?|${S}*${NO})${S}*\\d{2,5})(?=$|,${S})`,
  'u',
);
/** "entre Gorriti y Cabrera", "e/ 45 y 46" */
const BETWEEN = `(?:[eE]ntre${S}+|ENTRE${S}+|[eE]/${S}*)${NAME}${S}+[yY]${S}+${NAME}`;
/** What may stand behind the door: "entre 45 y 46", "y Av. La Plata", "x 35 y 37". */
const CROSS = `,?${S}*\\(?(?:${BETWEEN}|[xX]${S}*\\d{1,3}(?:-?[A-Z])?${S}+[yY]${S}+\\d{1,3}(?:-?[A-Z])?|(?:[yY]|[eE][sS][qQ](?:[uU][iI][nN][aA]|\\.)?|[cC]asi)${S}+(?:${KIND}(?!\\p{L})${S}*)?${NAME})(?![\\p{L}\\d])\\)?`;
/** "Av. Santa Fe y Callao", "Calle Thames esquina Honduras", "Calle 12 entre 45 y 46". */
const CORNER = new RegExp(
  `^${CLEAR}(?!\\p{L})${S}*(?:${NAME}?${S}+(?:[yY]|[eE][sS][qQ](?:[uU][iI][nN][aA]|\\.)?)${S}+(?:${KIND}(?!\\p{L})${S}*)?${NAME}|${NAME}?${S}+${BETWEEN})$`,
  'u',
);
/** "Thames 1500", "Gral. Lavalleja 450", "25 de Mayo 340", "Thames 1500 entre Gorriti y Cabrera". */
const BARE = `(?:\\d{1,2}${S}+${anyCase('de')}${S}+)?${PROPER}(?:${S}+(?:${LINK}${S}+){0,3}${PROPER}){0,4}(?:,?${S}*${NO}${S}*|${S}+(?:al${S}+)?)(?:\\d{3,4}|\\d\\.\\d{3})(?![\\d.,]*\\d)`;
const BARE_STREET = new RegExp(`^(${BARE})(?:${UNITS})?(?:${CROSS})?$`, 'u');
const BARE_AND_PLACE = new RegExp(`^(${BARE}(?:${UNITS})?)${S}+((?:(?:${LINK}${S}+){0,3}\\p{Lu}\\p{L}+(?:${S}+|$)){1,3})$`, 'u');
const BARE_AFTER_IN = new RegExp(`(?<!\\p{L})(?:en|sobre)${S}+(${BARE}(?:${UNITS})?)(?=${S}*(?:[,.;!|)]|$|${S}-${S}|${S}(?:con|y|a|entre)${S}))`, 'u');
/** "Palermo, Thames 1240", "Depto 2 amb Thames 1240", "Coghlan, Holmberg 2750. Triplex" */
const BARE_PIECE = new RegExp(
  `(?:^|(?<=\\p{L}|\\d)[,.]${S}+|(?<!\\p{L})(?:${anyCase('amb|ambientes?|dorm|dormitorios?|monoambiente|recámaras|habitaciones|depto|departamento|casa|piso|ph|venta|alquiler|venda')})\\.?${S}+)(${BARE}(?:${UNITS})?)(?=${S}*(?:[,.;!|)]|$|\\d{1,2}${S}+(?:dorm|amb|hab|rec)))`,
  'gu',
);
const DATE_STREET = new RegExp(`^\\d{1,2}${S}+de${S}+\\p{Lu}\\p{L}+${S}+\\d{3,5}(?!\\d)`, 'iu');

/** Words of ads. With one of them, "Name 1500" is a price, a size, a building or a year. */
const AD_WORD =
  /(?<!\p{L})(?:cerca|cerquita|pr[óo]xim[oa]|junto|entre|sobre|precio|pre[çc]o|price|valor|total(?:es)?|expensas|gastos?|hoa|iptu|condom[ií]nio|mantenimiento|comunidad|predial|anuncios?|an[úu]ncio|aviso|publicaci[óo]n|propiedad|inmueble|im[óo]vel|clave|vidriera|rentas?|rent|alquiler|alquilo|aluguel|aluga|venta|vendo|vende|venda|sale|se[ñn]a|reserva|anticipo|dep[óo]sito|deposit|fianza|garant[íi]a|comisi[óo]n|honorarios|cr[ée]dito|financi\p{L}*|cuotas?|infonavit|procrear|plan|bono|uva|ingresos?|sueldo|rentabilidad|inversi[óo]n|inversor\p{L}*|capital|c[óo]d(?:igo)?|code|ref(?:erencia|erence)?|id|mls|crea|creci|cucicba|matr?(?:[íi]cula)?|lic(?:encia|ense)?|tel(?:[ée]fono|efone)?|fax|cel(?:ular)?|m[óo]vil|phone|call|text|whatsapp|wpp|wsp|interno|zip|cp|cep|a[ñn]os?|anos?|year|fecha|built|constru\p{L}*|obra|pozo|pronta|lan[zç]amento|lanzamiento|estren[ao]r?|estreno|entrega|posesi[óo]n|disponib\p{L}*|dispon[ií]vel|available|desde|hasta|lote|lot|manzana|mz|frente|fondo|contrafrente|antig[üu]edad|orientaci[óo]n|altura|nivel(?:es)?|torres?|tower|edif[íi]cio|building|residencial|residence|complejo|country|club|emprendimiento|empreendimento|proyecto|projeto|desarrollo|unidad(?:es)?|unidades?|unit|suites?|piso|planta|floor|etapa|sector|superficie|[áa]rea|terreno|parcelas|metros?|kms?|minutos?|mins?|horas?|hrs?|cuadras?|size|mts?2?|sup|cub(?:ierta|iertos)?|dorm\p{L}*|amb(?:ientes?)?|ba[ñn]os?|banheiros?|quartos?|vagas?|rec[áa]maras?|beds?|baths?|cocheras?|garajes?|garagem|garage|estacionamientos?|baulera|bodega|trasteros?|jard[íi]n|parque|quincho|pileta|piscina|living|cocina|balc[óo]n|terraza|parrilla|playground|vigilancia|seguridad|seguran[çc]a|security|comercial|compras|privativa|conviv[êe]ncia|tranquil[ao]|segur[ao]|arborizada|casas?|departamentos?|deptos?|apartamentos?|aptos?|house|home|condo|apartment|ph|local(?:es)?|oficinas?|office|villa|studio|loft|usd|ars|mxn|brl|eur|aed|gbp|pesos|euros|d[óo]lares|reais|new|only|solo|s[óo]lo|apenas|oferta|oportuni\p{L}*|promo\p{L}*|copa|mundial|ideal|hermos[ao]|lind[ao]|excelente|ampli[ao]|nuev[ao]|nov[ao]|escuela|escola|colegio|school|banco|bank|metr[ôo]|subte|l[íi]nea|linha|estaci[óo]n|esta[çc][ãa]o|station|hospital|shopping|mall|google|barrio|bairro|zona|categor[íi]a|clase|capacidad|personas|pessoas|hu[ée]spedes|quedan|quincenas?|semanas?|semanal|mensual|mes(?:es)?|m[êe]s|temporada|noches?|noites?|d[íi]as?|diarias?|finde|enero|febrero|marzo|abril|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre|janeiro|fevereiro|mar[çc]o|maio|junho|julho|setembro|outubro|novembro|dezembro|navide[ñn]o|navidad|carnaval|pascuas?|verano|invierno|oto[ñn]o|primavera|r[ée]veillon|abl|aysa|tgi|arba|agip|agua|luz|gas|internet|cable|wifi|municipal(?:es)?|impuestos?|tasas?|taxas?|exp|parcela|[úu]til(?:es)?|modelo|cl[úu]ster|prototipo|cisterna|tinaco|tanque|p[óo]liza|tablaje|catastral|split|aire|trif[áa]sic[ao]|potencia|fot|fos|kva|btus?|litros|lts|hipoteca|consumo|energ[ée]tico|partida|padr[óo]n|folio|tomo|monto|seguro|muelle|and[eé]n|lunes|s[áa]bados?|domingos?|january|february|march|april|may|june|july|august|september|october|november|december)(?!\p{L})/iu;
/** Adjectives, not names: "Rua Tranquila", "CALLE CERRADA". */
const DESCRIBES_IT = /(?<!\p{L})(?:tranquil[ao]|segur[ao]|arborizada|asfaltada|pavimentada|cerrada|privad[ao]|peatonal|principal|sin salida|sem sa[íi]da)(?!\p{L})/iu;
const DATE_NAME = /(?:\d{1,2}|[xvi]+|\p{L}+)[^\S\n]+de[^\S\n]+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre|janeiro|fevereiro|mar[çc]o|maio|junho|julho|setembro|outubro|novembro|dezembro)/giu;

/** A count, a distance, a size or a time: the number in front of it is no door. */
const COUNTS =
  /^[^\S\n]*(?:%|\+|pacote(?!\p{L})|(?:com|con)[^\S\n]+(?:[áa]gua|luz|tudo|todo|iptu|condom|expensas)|\/[^\S\n]*m|[x×][^\S\n]*\d|[²º°]?[^\S\n]*(?:m²|m2|m|mts?\.?|metros?|mil|k|kms?|kil[óo]metros?|pesos|reais|euros|usd|mensais|mensual(?:es)?|mensal|cuadras?|quadras?|min(?:s|utos?|utes?)?|hs?|hrs?|horas?|hours?|sq|ft|(?:por|per)[^\S\n]+(?!r\$|us|\$)\p{L}+|andar(?:es)?|pavimentos?|elevador(?:es)?|ascensor(?:es)?|casas|lotes?|lojas|salas|torres?|apartamentos|aptos|deptos|departamentos|niveles|plantas|personas|pessoas|carros|autos|unidades?|dorm\p{L}*|amb(?:ientes?)?|ba[ñn]os?|banheiros?|lavabos?|wc|closets?|quartos?|qtos?|qts?|su[íi]tes?|vagas?|vgs?|garagens?|garagem|rec[áa]maras?|habitaci\p{L}*|cocheras?|trasteros?|beds?|baths?|cheques?|cuotas|parcelas|a[ñn]os|anos|d[íi]as|dias|noches)(?!\p{L}))/iu;

/** What belongs to another field, or to a sentence. */
const FACT =
  /[$€£@!?]|(?<!\p{L})(?:usd|ars|mxn|brl|eur|aed|gbp|u\$s|beds?|bedrooms?|br|bd|baths?|bathrooms?|ba|dorm\p{L}*|amb(?:ientes?)?|ba[ñn]os?|banheiros?|quartos?|qtos?|qts?|su[íi]tes?|vagas?|rec[áa]maras?|habitaci\p{L}*|cocheras?|garages?|garagens|parking|trasteros?|m2|m²|mts?2?|sq\.?|sqft|ft|venta|venda|alquiler|aluguel|renta|sale|rent|casa|depto|departamento|apartamento|house|condo|tel|cel|whatsapp|expensas|hoa|open|abierto|horario|hours?|con|com|with|min(?:utos)?|metros?|cuadras?|andar)(?!\p{L})|(?:m²|m2)(?!\p{L})|\d{4}[\s-]?\d{4}/iu;
/** "Luminoso, Balcón, Pool": capitals make no place of them. */
const FEATURE =
  /(?<!\p{L})(?:luminos[ao]|balc[óo]n|balcony|sacada|varanda|gourmet|churrasqueira|parrilla|quincho|pileta|piscina|pool|alberca|academia|gym|gimnasio|fireplace|yard|backyard|exterior|reformad[ao]|renovad[ao]|renovated|remodel\p{L}*|ascensor|elevador|elevator|trastero|terraza|lavadero|laundry|basement|cochera|garage|garagem|garaje|portaria|sal[ãa]o|seguridad|seguran[çc]a|excelente|hermos[ao]|amoblad[ao]|amueblad[ao]|mobiliad[ao]|furnished|amenities|hardwood|modern[ao]?|luxury|ready|vacant|updated|sum|cocina|living|calefacci[óo]n|contrafrente)(?!\p{L})|^(?:patio|garden|jard[íi]n|vista|frente|terrace)$/iu;
/** "Austin", "TX 78704", "Col. Del Valle", "London N10 2AX", "CABA", but not "newly remodeled". */
const PLACE_PIECE = new RegExp(`^(?:(?:${LINK}|\\p{Lu}[\\p{L}\\d'’./-]*|\\d[\\d-]{0,8}[A-Z]{0,2}|of|the|upon|on)(?:${S}+|$)){1,6}$`, 'u');

// ── Whose street it is ──────────────────────────────────────────────────────

/** "Colégio Marista: Rua Maringá, 78" */
const LANDMARK =
  /(?<!\p{L})(?:col[ée]gio|escola|escuela|school|hospital|supermercado|supermarket|shopping|farm[áa]cia|drogasil|sesc|universidade?|university|puntos? de inter[ée]s|pontos? de interesse)(?!\p{L})[^.!?]{0,60}$/iu;

/** From here on the ad is about who sells it: name, licence, phone and office. */
const SIGNATURE =
  /(?<!\p{L})(?:inmobiliaria|imobili[áa]ri[ao]s?|estamos (?:na|en)|im[óo]veis|bienes ra[ií]ces|propiedades|realty|realtors?|real estate|brokers?|brokerage|corredor(?:a|es)?|corretor(?:a|es)?|estate agents?|agents?|agente|asesor(?:a|es)?|creci|cucicba|mat(?:r[íi]cula|\.)|lic\.|martiller[oa]|sucursal|informes|inf\.|contact\p{L}*|cont[áa]ct\p{L}*|contato|(?:our|nuestras?|nossos?|nossas?) (?:office|oficinas?|escrit[óo]rio)|consultas|oficinas?(?:[^\S\n]+(?:de ventas|comercial))?[^\S\n]*:|oficina de ventas|(?:listing )?courtesy of|listed by|marketed by|(?:escrit[óo]rio|atendimento|matriz|stand|plant[ãa]o|nosso endere[çc]o|nuestra direcci[óo]n|our address)[^\S\n]*:|central de vendas|visit us|sales (?:gallery|office|cent(?:re|er))|marketing suite|show(?:room| home| flat)|leasing office|stand de vendas|plant[ãa]o de vendas|sala de ventas|decorado|nossa loja|redfin|zillow|vis[ií]t[ae]nos|visite-nos|re\/max|remax|century 21|coldwell banker|keller williams|kw|sotheby['’]?s|compass|berkshire hathaway|knight frank|savills|foxtons|winkworth|engel (?:&|y|and) v[öo]lkers|tel(?:s|[ée]fonos?|efones?)?\.?(?=[^\S\n]*[:\d(+])|whats?app|wpp|wsp|cel(?:ular)?\.?(?=[^\S\n]*[:\d(+]))(?!\p{L})|[\p{L}\d._-]+@[\p{L}\d-]+\.|(?<!\p{L})www\.|https?:/iu;
/** "No broker fee" speaks of no broker. */
const NO_AGENTS = /(?<!\p{L})(?:no|sin|sem)[^\S\n]+(?:brokers?|agents?|inmobiliarias?|corredores|corretores)(?:[^\S\n]+fees?)?(?!\p{L})/giu;
/** "4781-0000", "(312) 555-0199", "+54 9 11 5555 1234", but no price or range of years. */
const PHONE = /(?<![\d.,$€£]|[$€£][^\S\n])(?:\+\d|\(\d{2,4}\)[^\S\n]*\d|\d{2,4}[^\S\n-]\d{3,4}-\d{4}|\d{3}-\d{3}-\d{4}|\d{4,5}-\d{4}(?!\d)|\d{9,}(?!\d))/u;
const isSignature = (line: string) => SIGNATURE.test(line.replace(NO_AGENTS, ' ')) || PHONE.test(line);
/** "Knight Frank", "Toribio Achával", "Compass": a name on a line of its own. */
const NAME_LINE = /^\p{Lu}[\p{L}'’.&-]*(?:[^\S\n]+(?:&|and|y|e|\p{Lu}[\p{L}'’.&-]*)){0,4}$/u;
const PRICE = /[$€£]|(?<!\p{L})(?:usd|ars|mxn|brl|eur|aed|gbp)(?!\p{L})/iu;
/** "Cerca de:", "Medios de transporte:", "Línea D". */
const NEARBY =
  /(?<!\p{L})(?:cerca|cercan\p{L}*|pr[óo]xim[oa]s?|transportes?|colectivos?|subte|metr[ôo]|perto|schools?|col[ée]gios|escuelas|escolas|l[íi]nea|linha|accesos?|a pasos|puntos de inter[ée]s|nearby|near|close to|walk\p{L}*|vizinhan[çc]a|entorno|alrededores)(?!\p{L})/iu;
/** In front of a street that only tells the way: "a 2 cuadras de Av. Santa Fe 3200", "near 500 Main St". */
const ONLY_NEAR =
  /(?<!\p{L})(?:cerca|pr[óo]xim[oa]|cuadras?|quadras?|metros|mts|pasos|passos|frente a|junto a|esquina|min\p{L}*|altura|hasta|desde|desemboca|acceso|near|off|from|close|walk\p{L}*|blocks?|steps|miles?|by|along|behind|next|opposite|between|(?:our|nuestra|nossa|nosso)[^\S\n]+\p{L}+|viewings?|visitas?|coordinar|agend\p{L}*|entrada[^\S\n]+(?:por|en)|ingreso[^\S\n]+(?:por|en)|entrance|sold|vendid[ao]s?|zoned|schools?|consultas|oficinas?(?:[^\S\n]+de ventas)?:|oficina de ventas|mail|applications?|(?:bus|train)[^\S\n]+stop|em frente|ao lado|vizinh[ao]|perti?n?ho|perto)(?!\p{L})[^.!?]{0,40}$/iu;

/** "FOR SALE: 1420 Elm St", "En venta - Thames 1500". */
const SALE_WORDS =
  'just listed|new listing|for sale|for rent|to let|open house|en venta|en alquiler|en renta|se vende|se alquila|se renta|venta|alquiler|vendo|alquilo|rento|[àa] venda|vende-se|aluga-se|para alugar|venda|aluguel|due[ñn]o vende';
const BEFORE_THE_STREET = new RegExp(`^(?:${SALE_WORDS})${S}*[:!–—-]+${S}*`, 'iu');
const DECORATION = /^[^\p{L}\d#]+|[^\p{L}\d.)º°"”']+$/gu;
/** Parts of a line, with what separates them. */
const PARTS = /([^\S\n]*(?:[|•·;]|\p{Extended_Pictographic}\uFE0F?)[^\S\n]*|[^\S\n]+[-–—][^\S\n]+)/u;
const MAX_PART = 200;

const NAMES_A_HOME =
  /(?<!\p{L})(?:house|homes?|condo\p{L}*|apartment|flat|maisonette|villa|studio|loft|duplex|townho(?:use|me)|bungalow|cottage|colonial|terrace|penthouse|land|office|casas?|caba[ñn]a|chalet|d[úu]plex|depto|dpto|departamento|apartamento|apto|ap[êe]|ph|piso|[áa]tico|monoambiente|quinta|local|oficina|terreno|lote|galp[ãóo]o?n?|sobrado|kitnet|cobertura|sala)(?!\p{L})/iu;
const ONLY_SALE_WORDS = new RegExp(`^(?:(?:${SALE_WORDS})[^\\p{L}\\d]*)+$`, 'iu');

/** "Renovado 2020", "Plan Nuevo 2026": as likely a year as a door. */
const MAY_BE_YEAR = /^\p{L}+[^\S\n]+(?:19[89]\d|20[0-3]\d)$|[^\S\n](?:201[5-9]|202\d|203[0-5])$/u;
/** Where "Name 1500" is how people write a street. */
const BARE_MARKETS = new Set(['AR', 'MX', 'ES', 'UY', 'CL', 'CO', 'PE']);

interface Where {
  /** The neighborhood, if known: "Palermo 1425" is no street. */
  place?: string;
  market?: string | null;
}

function isBareStreet(street: string, { place, market }: Where): boolean {
  if (market && !BARE_MARKETS.has(market)) return false;
  if (DATE_STREET.test(street)) return true;
  // "Palermo 1425" is a district and its code.
  const name = street.replace(/[^\S\n]*(?:n[º°]|nro\.?|#|(?<=[^\S\n])al(?=[^\S\n]))?[^\S\n]*\d.*$/iu, '');
  // "Juan Domingo Perón 1450": of a long name the first word tells.
  const words = name.split(/\s+/);
  return (
    /\p{L}{3}/u.test(name) &&
    !AD_WORD.test(words.length > 2 ? `${words[0]} ${words.at(-1)}` : name) &&
    !MAY_BE_YEAR.test(street) &&
    name.toLowerCase() !== place?.toLowerCase()
  );
}

/** A street that says it is one, at the start of `part`, up to its door. */
function clearStreetAt(part: string): string | undefined {
  if (/^\d/.test(part)) {
    const english = part.match(ENGLISH_STREET)?.[0];
    if (english) return NOT_A_NAME.test(english) ? undefined : english;
    const highway = part.match(ENGLISH_HIGHWAY)?.[0];
    if (highway) return highway;
    const loose = (part.match(ENGLISH_LOOSE) ?? part.match(ENGLISH_LAST))?.[0];
    if (loose) {
      const isSize = /sq(?:uare)?\.?$/i.test(loose) && /^[^\S\n]*(?:ft|feet|f|m)/i.test(part.slice(loose.length));
      return isSize || NOT_A_NAME.test(loose) || PART_OF_HOME.test(loose) ? undefined : loose;
    }
    const name = part.match(WITH_POSTCODE)?.[1]?.trim();
    const heading = part.split(',')[0]!;
    return name && !NOT_A_NAME.test(heading.replace(/(?<=\d.*)[^\S\n](?:apt|unit|suite|#).*$/iu, '')) && !HEADLINE.test(name) && !HEADLINE.test(heading.replace(new RegExp(`${UNITS}$`, 'u'), '')) && !/[^\S\n](?:in|with|for)[^\S\n]/.test(heading) ? name : undefined;
  }
  const named = part.match(NAMED_STREET)?.[0];
  if (named) {
    const rest = part.slice(named.length);
    const unit = new RegExp(`^${UNITS}`, 'u').test(rest);
    if (!unit && !new RegExp(`^${S}+[xX]${S}*\\d{1,3}(?:-?[A-Z])?${S}+[yY]${S}`, 'u').test(rest) && COUNTS.test(rest)) return undefined;
    // "Rua Pamplona, 2 algo": a small number in front of a word counts it.
    const crossed = new RegExp(`^${CROSS}`, 'u').test(rest);
    if (!unit && !crossed && /(?<!\d)\d{1,2}$/.test(named) && /^[^\S\n]+(?!(?:de|del|con|com|y|e|en|em|na|no|esquina|a|al|with)(?!\p{L}))\p{Ll}/u.test(rest) && !new RegExp(`${NO}${S}*\\d+$`, 'u').test(named)) return undefined;
    const name = named.replace(DATE_NAME, ' ').replace(/km\.?(?=[^\S\n]*\d)/iu, ' ');
    const kind = name.match(new RegExp(`^${KIND}`, 'u'))?.[0] ?? '';
    return (IS_CLEAR.test(named) ? DESCRIBES_IT : AD_WORD).test(name.slice(kind.length)) || DESCRIBES_IT.test(name.slice(kind.length)) ? undefined : named;
  }
  if (CORNER.test(part)) return DESCRIBES_IT.test(part) ? undefined : part;
  return undefined;
}

const UNITS_AT_START = new RegExp(`^${UNITS}`, 'u');

/** The street at the start of `part`, with the unit and the places behind it. */
function streetIn(part: string, where: Where, wholeLine = true): string | undefined {
  const flat = part.match(FLAT_FIRST)?.[0] ?? '';
  const body = part.slice(flat.length);
  let street = clearStreetAt(body);
  if (!street && wholeLine) {
    const typed = body.match(LOWERCASE_STREET)?.[0];
    if (typed) {
      const name = typed.replace(new RegExp(`^${KIND}`, 'u'), '');
      if (DESCRIBES_IT.test(name) || AD_WORD.test(name)) return undefined;
      return typed + (body.slice(typed.length).match(UNITS_AT_START)?.[0] ?? '');
    }
    const lower = body.match(ENGLISH_LOWERCASE)?.[0];
    if (lower) return NOT_A_NAME.test(lower) || PART_OF_HOME.test(lower) || /(?<!\p{L})(?:to|from|of|the|and|on|in|at|a|way|near|by)(?!\p{L})/iu.test(lower) ? undefined : flat + lower;
    const [first = ''] = body.split(/,[^\S\n]*(?=\p{Lu})/u);
    // "Vidal 2360 CABA", "Thames 1500 Palermo Soho"
    const placed = first.match(BARE_AND_PLACE);
    const bare = (body.match(BARE_STREET) ?? first.match(BARE_STREET))?.[0] ?? (placed && !AD_WORD.test(placed[2]!) && !FACT.test(placed[2]!) && !FEATURE.test(placed[2]!) ? placed[1] : undefined);
    if (bare && isBareStreet(bare.match(new RegExp(`^${BARE}`, 'u'))![0], where)) street = bare;
  }
  if (!street || (flat && !/^\d/.test(street))) return undefined;

  let rest = body.slice(street.length);
  const units = rest.match(UNITS_AT_START)?.[0] ?? '';
  let address = flat + street + units;
  rest = rest.slice(units.length);
  const between = rest.match(new RegExp(`^${CROSS}`, 'u'))?.[0] ?? '';
  address += between;
  rest = rest.slice(between.length);
  // "New York, NY 10118" may follow without a comma, and so may the state.
  const pieces = rest.split(/(?:,|(?<!C\.P)\.)(?=[^\S\n]|$)[^\S\n]*/, 7);
  for (const [i, piece] of pieces.entries()) {
    if (!piece.trim() && i === 0) continue;
    const text = piece.trim();
    const isUnit = UNIT_PIECE.test(text);
    // "Col. Juárez": the full stop belongs to the word.
    const joined = /^\p{Lu}\p{L}{0,3}$/u.test(text) && rest.includes(`${text}. `) ? undefined : text;
    if (joined === undefined) {
      const next = `${text}. ${pieces[i + 1] ?? ''}`.trim();
      if (!PLACE_PIECE.test(next) || FACT.test(next)) break;
      address += `, ${next}`;
      pieces[i + 1] = '';
      continue;
    }
    if (!text) continue;
    if (!isUnit && (!PLACE_PIECE.test(text) || FEATURE.test(text) || FACT.test(text.replace(/(?:^Bath(?!\p{L}))?[^\S\n]*(?:(?<!\p{L})[A-Z]{1,2}\d[A-Z\d]?[^\S\n]+\d[A-Z]{2})?$/u, '')))) {
      // "Austin, TX 78704 with a big yard"
      const state = text.match(/^(?:\p{Lu}\p{L}+[^\S\n]+){0,2}[A-Z]{2}[^\S\n]+\d{5}(?:-\d{4})?(?=[^\S\n]+\p{Ll})/u)?.[0];
      if (state) address += `, ${state}`;
      break;
    }
    // A new sentence is no place: "12 Oak St. Lovely Home".
    if (!isUnit && !rest.includes(`,`) && i > 0) break;
    if (!isUnit && /\.[^\S\n]*$/.test(rest.slice(0, rest.indexOf(text)))) break;
    address += i === 0 && !isUnit ? ` ${text}` : `, ${text}`;
  }
  return address.replace(/[\s,;:]+$/, '').replace(/(?<=\d|\p{L}{4}|[^\S\n]\p{Lu}["”']?)\.$/u, '');
}

const BR_STATE =
  /^(?:AC|AL|AP|AM|BA|CE|DF|ES|GO|MA|MT|MS|MG|PA|PB|PR|PE|PI|RJ|RN|RS|RO|RR|SC|SP|SE|TO)(?!\p{L})(?:,?[^\S\n]*(?:CEP:?[^\S\n]*)?\d{5}-?\d{3}(?!\d))?/u;

/** "Lot 27 Pine Ridge Road", "Building 12 Bay Square": no door. */
const NUMBER_OF_IT = /(?<!\p{L})(?:lots?|plots?|parcel|building|bldg|block|tower|villa|phase)[^\S\n]*#?$/iu;

/** Where in a sentence a street may begin. */
const MAY_START = new RegExp(`(?<![\\p{L}\\d.,$€£#/-])(?:${KIND}(?=[^\\S\\n.\\d])|(?=\\d{1,6}[a-zA-Z]?${S}+[\\p{Lu}\\d]))`, 'gu');

/** "Welcome to 1420 Elm St!", "Piso en venta en Calle de Alcalá, 200", "en Guise 1850". */
function streetInside(part: string, where: Where): string | undefined {
  for (const m of part.matchAll(MAY_START)) {
    const ahead = part.slice(0, m.index);
    if (ONLY_NEAR.test(ahead) || LANDMARK.test(ahead) || NUMBER_OF_IT.test(ahead)) continue;
    // "Ruta 9 km 60" in a sentence is the way there.
    if (new RegExp(`^${KIND}[^,.]{0,30}(?<!\\p{L})[kK][mM]\\.?${S}*\\d`, 'u').test(part.slice(m.index))) continue;
    const street = streetIn(part.slice(m.index), where, false);
    // One digit is too little to tell a door inside a sentence.
    if (street && /\d{2}/.test(street)) return street;
  }
  const bare = part.match(BARE_AFTER_IN);
  if (bare && !ONLY_NEAR.test(part.slice(0, bare.index)) && isBareStreet(bare[1]!.match(new RegExp(`^${BARE}`, 'u'))![0], where)) return bare[1]!.replace(/\.$/, '');
  for (const m of part.matchAll(BARE_PIECE)) {
    if (!ONLY_NEAR.test(part.slice(0, m.index)) && isBareStreet(m[1]!.match(new RegExp(`^${BARE}`, 'u'))![0], where)) return m[1]!.replace(/\.$/, '');
  }
  return undefined;
}

/** "Carnaval 1200" next to "Pascuas 700", "ABL 4500" next to "Expensas 85000": a list of amounts. */
const NAMED_AMOUNT = /^(?!(?:usd|u\$s|ars|mxn|eur)(?!\p{L}))\p{L}[\p{L} .]{1,25}[:$ ]+\d[\d.,]{2,}$/iu;

/** `lines` are trimmed and not empty. */
export function findStreet(all: string[], where: Where = {}): string | undefined {
  // What comes after the agency's name or phone is about the agency.
  const end = all.findIndex((line, i) => i > 0 && isSignature(line.slice(0, 500)));
  const lines = (end < 0 ? all : all.slice(0, end)).map((line) => line.slice(0, 500));
  // The agency may also open the ad.
  const opening = isSignature(lines[0] ?? '') && !NAMES_A_HOME.test(lines[0]!) ? 2 : 0;
  const priced = lines.findIndex((line) => PRICE.test(line));

  const usable: Array<{ parts: string[]; at: number; corners: boolean }> = [];
  let corners = true;
  for (const [at, line] of lines.entries()) {
    if (line.length <= 60 && NEARBY.test(line)) {
      corners = false;
      // "Próximo a:" has a list under it.
      if (/:$/.test(line)) break;
    }
    if (at < opening) continue;
    // An office under a name that is no known word: "Knight Frank", "Toribio Achával".
    const isName = (l: string | undefined) =>
      l != null && NAME_LINE.test(l) && !AD_WORD.test(l) && !NAMES_A_HOME.test(l) && l.toLowerCase() !== where.place?.toLowerCase();
    if (priced >= 0 && at - 1 > priced && isName(lines[at - 1])) break;
    usable.push({ parts: line.split(PARTS), at, corners });
  }

  const accept = (address: string | undefined, corner: boolean) => address && (corner || /\d{2}/.test(address)) ? address : undefined;
  for (const inside of [false, true]) {
    for (const { parts, at, corners: cornersHere } of usable) {
      for (let i = 0; i < parts.length; i += 2) {
        const part = parts[i]!.replace(DECORATION, '').replace(BEFORE_THE_STREET, '').replace(DECORATION, '');
        if (part.length < 5 || part.length > (inside ? 500 : MAX_PART) || !/\p{L}/u.test(part)) continue;
        if (i > 0 && LANDMARK.test(parts[i - 2]!)) continue;
        const address = accept(inside ? streetInside(part, where) : streetIn(part, where), cornersHere);
        if (!address) continue;
        if (!inside && NAMED_AMOUNT.test(part) && !clearStreetAt(part)) {
          const next = [parts[i - 2], parts[i + 2], ...(parts.length === 1 ? [lines[at - 1], lines[at + 1]] : [])];
          if (next.some((other) => other && NAMED_AMOUNT.test(other.replace(DECORATION, '')) && !clearStreetAt(other))) continue;
        }
        // "Rua Augusta, 1500 - Bloco B - apto 45"
        const units: string[] = [];
        for (let j = i + 2; j < parts.length && UNIT_PIECE.test(parts[j]!.trim()); j += 2) units.push(parts[j]!.trim());
        // "Cambuí, Campinas - SP, 13024-000"
        const state = address.includes(',') && !units.length ? parts[i + 2]?.match(BR_STATE)?.[0] : undefined;
        return [state ? `${address} - ${state}` : address, ...units].join(', ');
      }
    }
  }
  return undefined;
}

/** "2 bed flat in Clapham", "Depto 3 ambientes": what a model may give for an address. */
export const describesHome = (text: string): boolean =>
  NOT_A_NAME.test(text) || /(?<!\p{L})(?:dorm\p{L}*|amb(?:ientes?)?|quartos?|rec[áa]maras?|habitaci\p{L}*|suites?)(?!\p{L})/iu.test(text);

/** Whether a labelled or answered address names a street, not only an area. */
export const isStreet = (address: string, market?: string | null): boolean =>
  streetIn(address.replace(DECORATION, ''), { market }) !== undefined;

/** A labelled street without the sentence behind it: "Av. Rivadavia 6850, a media cuadra del subte". */
export function withoutSentence(address: string, market?: string | null): string {
  const street = streetIn(address.replace(DECORATION, ''), { market });
  return street && address.startsWith(street) && /^[\s,.;–-]*\p{Ll}/u.test(address.slice(street.length)) ? street : address;
}

// ── Keeping it out of public text ───────────────────────────────────────────

const PLAIN: Record<string, string> = { a: 'aáàâãä', e: 'eéèêë', i: 'iíìîï', o: 'oóòôõö', u: 'uúùûü', c: 'cç', n: 'nñ' };
const withAccents = (word: string) =>
  word
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[aeioucn]/g, (l) => `[${PLAIN[l]}]`);
const GAP = "[ \\t\\u00a0.,:#'’/-]{1,5}(?:(?:nro|n[º°o]?|num|n[úu]mero|al)[ \\t\\u00a0.,#º°]{1,3}|(?:n[º°]|#)(?=\\d))?";
const SAME_WORD = [
  ...EN_SUFFIXES,
  ...EN_LOOSE_SUFFIXES,
  ['avenida', 'avda', 'av'], ['calle', 'cl', 'c'], ['rua', 'r'], ['alameda', 'al'], ['carretera', 'ctra'], ['pasaje', 'pje'],
  ['travessa', 'trav'], ['estrada', 'estr'], ['rodovia', 'rod'], ['praca', 'pca'], ['plaza', 'pza', 'plza'],
  ['boulevard', 'blvd', 'bv'], ['calzada', 'calz'], ['general', 'gral'], ['saint', 'st'], ['fort', 'ft'], ['mount', 'mt'], ['doctor', 'dr'], ['north', 'n'], ['south', 's'], ['east', 'e'], ['west', 'w'],
  ['1st', 'first'], ['2nd', 'second'], ['3rd', 'third'], ['4th', 'fourth'], ['5th', 'fifth'], ['6th', 'sixth'], ['7th', 'seventh'], ['8th', 'eighth'], ['9th', 'ninth'], ['10th', 'tenth'],
];
const plain = (word: string) => word.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const sameWords = (word: string) => [...new Set([word, ...SAME_WORD.filter((group) => group.includes(plain(word))).flat()])];
const EN_ENDINGS = new Set([...EN_SUFFIXES, ...EN_LOOSE_SUFFIXES].flat().concat(EN_LAST_WORDS));
const KIND_WORDS = new Set([...CLEAR_KINDS, ...LOOSE_KINDS].map((k) => plain(k.replace(/\\\.\??|\//g, ''))));
const SOME_KIND = 'avenida|avda|av|calle|rua|alameda|carretera|ruta|pasaje|boulevard|blvd|diagonal|paseo';

const wordsOf = (text: string) =>
  text
    .replace(/(\d)\.(?=\d{3}(?!\d))/g, '$1')
    .replace(/(?<![\p{L}])(?:n\.?[º°]|nro\.?|n[úu]m\.?|n[úu]mero|no\.(?=\s*\d)|n(?:\.\s*|\s+)(?=\d)|al(?=\s+\d))/giu, ' ')
    .match(/[\p{L}\p{M}\p{N}]+(?:['’]s(?!\p{L}))?/giu) ?? [];

function wordPattern(word: string): string {
  if (/^\d{4,5}$/.test(word)) return `${word.slice(0, -3)}[.,]?${word.slice(-3)}`;
  // "St Mary's Road" and "St Marys Road"
  const possessive = word.match(/^(\p{L}{3,})['’]?s$/iu)?.[1];
  if (possessive) return `${withAccents(possessive)}['’]?s`;
  return `(?:${sameWords(word).map(withAccents).join('|')})`;
}
const wordsPattern = (words: string[]) => words.map(wordPattern).join(GAP);

const COMPASS = /^(?:n|s|e|w|ne|nw|se|sw|north|south|east|west)$/i;
/** "2614 NW 5th Ave" and "2614 5th Ave". */
function englishPattern(words: string[]): string {
  const [first = '', ...rest] = words;
  if (!/^\d/.test(first) || !rest.some((word) => !COMPASS.test(word))) return wordsPattern(words);
  const main = rest.findIndex((word) => !COMPASS.test(word));
  const names = rest.map((word, i) => {
    if (!COMPASS.test(word)) return i > main ? `${GAP}${wordPattern(word)}` : wordPattern(word);
    return i > main ? `(?:${GAP}${wordPattern(word)}(?![\\p{L}\\d]))?` : '';
  });
  return `${wordPattern(first)}${GAP}(?:(?:north|south|east|west|[ns][ew]?|[ew])\\.?${GAP})?${names.join('')}`;
}

/** "Av. del Libertador 4850" is "Libertador 4850" in a heading, "Insurgentes Sur 1520" is "Insurgentes 1520". */
function namePattern(names: string[], door: string): string {
  const side = names.length > 1 && /^(?:sur|norte|sul|oriente|poniente|este|oeste)$/i.test(names.at(-1)!) ? names.at(-1)! : undefined;
  const own = side ? names.slice(0, -1) : names;
  const main = own.at(-1) ?? '';
  const short = main.length > 3 && !/^\d/.test(main) && door.length > 1;
  const pattern = short
    ? `${own.slice(0, -1).map((word) => `(?:${wordPattern(word)}${GAP})?`).join('')}${wordPattern(main)}`
    : wordsPattern(own);
  // "Virrey del Pino al 2400" for number 2458
  const doors = /^\d{3,5}$/.test(door) ? `(?:${wordPattern(door)}|${wordPattern(`${door.slice(0, -2)}00`)})` : wordPattern(door);
  const flat = `(?:${S}?[/-]${S}?\\d{2,4}(?![\\d.,]*\\d|${S}*\\p{L}))?`;
  return `${pattern}${side ? `(?:${GAP}${wordPattern(side)})?` : ''}${GAP}${doors}${flat}`;
}

/** Name and door of an address that is known to be one, whatever its street is called. */
function doorOf(address: string): { street: string; after: string } | undefined {
  const clean = address.replace(DECORATION, '');
  const body = clean.slice((clean.match(FLAT_FIRST)?.[0] ?? '').length);
  const known = clearStreetAt(body) ?? body.match(new RegExp(`^${BARE}`, 'u'))?.[0];
  if (known) return { street: known, after: body.slice(known.length) };
  if (/^\d/.test(body)) {
    // "742 Evergreen Way, Austin", "9 Broadway"
    const street = body.match(/^\d{1,6}[a-z]?[^\S\n]+[^,\n|]{3,60}/iu)?.[0];
    return street && /^\S+[^\S\n]+(?:\p{L}|\d+(?:st|nd|rd|th))/iu.test(street) ? { street: street.replace(new RegExp(`${UNITS}$`, 'u'), ''), after: body.slice(street.length) } : undefined;
  }
  // "Largo do Arouche, 96, apto 41", "Rua Pio XI 45"
  const street = body.match(/^\p{L}[^,\n|]{2,60}?(?:,[^\S\n]*|[^\S\n]+)(?:n[º°]?\.?[^\S\n]*|nro\.?[^\S\n]*|km[^\S\n]*)?\d{1,5}(?![\d.]*\d)/iu)?.[0];
  if (street) return { street, after: body.slice(street.length) };
  // "Rose Cottage, 14 High Street, Lewes"
  const inner = body.indexOf(', ');
  if (inner > 0 && /\d/.test(body)) return doorOf(body.slice(inner + 2));
  // "Av. Santa Fe y Callao, Recoleta"
  const corner = body.split(',')[0]!;
  return CORNER.test(corner) ? { street: corner, after: body.slice(corner.length) } : undefined;
}

const LABEL = '(?<!(?:excelente|inmejorable|[óo]tima|[óo]ptima|privilegiada|great|prime|excellent|perfect)[^\\S\\n])(?:address|direcci[óo]n|endere[çc]o|location|ubicaci[óo]n|localiza[çc][ãa]o)';
const HERE = '\uE000';
/** In a big Brazilian city the postcode is the street. */
const CEP = /[^\S\n]{0,3}[,–-]?[^\S\n]{0,3}(?<!\p{L})CEP:?[^\S\n]{0,3}\d{5}-?\d{3}(?!\d)/giu;
/** What leads up to a street in a sentence goes with it: "ubicada en", "located at", "Welcome to". */
const LEADS_UP = new RegExp(
  `(?:(?<!\\p{L})${LABEL}${S}*[:-]${S}*|(?<!\\p{L})(?:(?:(?:is|fica|queda|est[áa])${S}+)?(?:located|ubicad[oa]|situad[oa]|localizad[oa]|sit[oa])${S}+)?(?:at|on|in|to|en|sobre|em|na|no|às?|del?|d[ao]s?|of|la|el|a)${S}+(?:(?:la|the)${S}+)?)?(?:(?<!\\p{L})(?:flat|apartment|apt\\.?|unit|suite)${S}+${FLAT_NO},?${S}+)?${HERE}`,
  'giu',
);

/**
 * The text without the street, however it is spelled there, for the public title and
 * description: the address has a field of its own, which the agent may keep hidden.
 */
export function withoutStreet(text: string, address: string): string {
  const door = doorOf(address);
  if (!door) return text;
  // "Rua Itacolomi, 333/71" is "Rua Itacolomi, 333" in a sentence.
  let words: string[] = wordsOf(/^\d/.test(door.street) ? door.street : door.street.replace(/(\d)[^\S\n]?[/-][^\S\n]?\d{1,4}$/, '$1'));
  if (words.length < 2 || words.length > 14) return text;
  let ahead = `(?:(?:${SOME_KIND})\\.?${S}+)?`;
  let ending = '';
  // "Apartment 8, The Maltings,"
  const flat = wordsOf(address.replace(DECORATION, '').match(FLAT_FIRST)?.[0] ?? '');
  const number = words.find((w) => /^\d/.test(w)) ?? '';
  if (words.length > 2 && KIND_WORDS.has(plain(words[0]!)) && /\d{2}/.test(words.at(-1)!)) {
    // "Av. Cabildo 2350" is "Cabildo 2350" in a sentence.
    ahead = `(?:(?:${sameWords(words[0]!).map(withAccents).join('|')}|${SOME_KIND})[ \\t.,/]{1,3})?`;
    words = words.slice(1);
  } else if (/^\d/.test(words[0]!) && words.length > 2 && EN_ENDINGS.has(plain(words.at(-1)!)) && (words.length > 3 || number.length > 2 || (number.length > 1 && words[1]!.length > 5))) {
    // "1812 Maple Ridge Dr" is "1812 Maple Ridge" there.
    ending = `(?:${GAP}${wordPattern(words.at(-1)!)}(?![\\p{L}\\d]))?`;
    words = words.slice(0, -1);
  }
  const last = words.at(-1)!;
  const name = /^\d/.test(last) && !/^\d+(?:st|nd|rd|th)$/i.test(last) ? namePattern(words.slice(0, -1), last) : englishPattern(words);
  if (flat.length) ahead = `(?:${wordsPattern(flat)}${GAP})?${ahead}`;
  const street = new RegExp(`(?<![\\p{L}\\d])${ahead}${name}(?![\\p{L}\\d]|${S}*m[²2])${ending}`, 'giu');
  // "sobre Thames entre Paraguay y Guatemala" names the block.
  const block =
    /^\d{2,5}$/.test(last) && words.slice(0, -1).some((w) => w.length > 3)
      ? new RegExp(`(?<![\\p{L}\\d])${ahead}${wordsPattern(words.slice(0, -1))}(?=,?${S}+(?:entre${S}|e/|esq))`, 'giu')
      : undefined;
  const area = wordsOf(door.after.replace(UNITS_AT_START, '').replace(new RegExp(`^${CROSS}`, 'u'), ''));
  const areaBehind = area.length > 0 && area.length < 16 ? new RegExp(`${HERE}[\\s.,–-]{1,4}${wordsPattern(area)}(?![\\p{L}\\d])`, 'giu') : undefined;
  const unitsBehind = new RegExp(`${HERE}(?:[ \\t,/|•·–-]{1,5}${UNIT}){1,3}`, 'gu');
  const betweenBehind = new RegExp(`${HERE}${CROSS}`, 'gu');
  const spelled = words.map(plain).filter((w) => w.length > 2 || /\d/.test(w));

  const out: string[] = [];
  for (const line of text.split('\n')) {
    // "www.1420elmst.com", "maps/search/?query=1420+Elm+St"
    const links = line.replace(/(?:https?:\/\/|www\.)\S{1,500}|[\p{L}\d-]{1,60}\.com(?:\/\S{0,300})?(?![\p{L}\d])/giu, (link) => {
      const letters = plain(link);
      return spelled.length > 1 && spelled.every((w) => letters.includes(w)) ? '' : link;
    });
    let less = links.replace(street, HERE);
    if (block) less = less.replace(block, HERE);
    if (less === line) {
      const open = line.replace(CEP, '').trim();
      if (open || !line.trim()) out.push(open === line.trim() ? line : open);
      continue;
    }
    less = less.replace(unitsBehind, HERE).replace(betweenBehind, HERE);
    if (areaBehind) less = less.replace(areaBehind, HERE);
    less = less.replace(CEP, '').replace(/[^\S\n]{0,3}[,–-]?[^\S\n]{0,3}(?<!\d)\d{5}-\d{3}(?![\d-])/g, '');
    // Bold marks of WhatsApp stood around the whole.
    less = less.replace(/\*/g, '');
    const tidy = less
      .replace(LEADS_UP, HERE)
      .replace(new RegExp(`(?:📍\\uFE0F?${S}*)?${HERE}(?:\\.(?=${S}*[\\p{Ll},]))?`, 'gu'), ' ')
      .replace(/\([^\S\n]*\)/g, ' ')
      .replace(/[^\S\n]{2,}/g, ' ')
      .replace(/ (?=[,.;:!?])/g, '')
      .replace(/([.!?:])[,;.]+(?=\s|$)/g, '$1')
      .replace(/[,;]+(?=[,;.!?])/g, '')
      .replace(/(?:[|•·;,–—-] ?)+(?=[|•·;–—-] )/g, '')
      .replace(/^[\s,.;:|•·–—!-]+|[\s,;:|•·–—-]+$/g, '');
    if (/\p{L}{2}|\d/u.test(tidy)) out.push(tidy);
  }
  return out.join('\n').trim();
}

/**
 * What to call the home: the first line, less the street. With nothing of it left, a
 * line under it that names the home, or '' for the form to fill in.
 */
export function headingWithoutStreet(lines: string[], address: string): string {
  const first = lines[0] ?? '';
  const rest = withoutStreet(first, address);
  if (rest === first) return first;
  if (/\p{L}{3}/u.test(rest) && NAMES_A_HOME.test(rest) && !ONLY_SALE_WORDS.test(rest)) return rest;
  return (
    lines.slice(1, 4).find((l) => l.length <= 120 && !/[\d:]/.test(l) && NAMES_A_HOME.test(l) && withoutStreet(l, address) === l) ?? ''
  );
}
