import { and, asc, eq, type SQL } from 'drizzle-orm';
import {
  actorRecordPredicate,
  db,
  listings,
  resolveWorkspaceScope,
  type WorkspaceScope,
} from '@reeltor/db';
import { detectViewingIntent, pickedListingIndex } from '@reeltor/conversation';
import { projectPublic, publicListingTitle } from '@reeltor/listings';

export interface ActiveListingSummary {
  id: string;
  /** What the buyer may see of it; null when the agent hid it. */
  addressPublicPart: string | null;
  neighborhood: string | null;
  propertyType: string | null;
  /** Tell two apart that share the rest. */
  priceCents: number | null;
  currency: string | null;
}

/** How a listing is named to a buyer who has to pick one. */
export function rosterLabel(
  row: Pick<ActiveListingSummary, 'neighborhood' | 'addressPublicPart' | 'propertyType'>,
  locale: string | null,
): string {
  return (
    row.neighborhood?.trim() ||
    row.addressPublicPart?.trim() ||
    publicListingTitle({ propertyType: row.propertyType }, locale)
  );
}

/** `rosterLabel` for a list to pick from: says more of those named alike. */
export function rosterLabels(
  rows: ActiveListingSummary[],
  locale: string | null,
): string[] {
  const known = (row: ActiveListingSummary) =>
    [
      rosterLabel(row, locale),
      row.addressPublicPart?.trim(),
      publicListingTitle({ propertyType: row.propertyType }, locale),
      row.priceCents !== null &&
        `${row.currency ?? 'USD'} ${Math.round(row.priceCents / 100).toLocaleString(locale ?? 'en')}`,
    ].filter((part): part is string => Boolean(part));
  const label = (row: ActiveListingSummary, parts: number) =>
    [...new Set(known(row).slice(0, parts))].join(' · ');
  return rows.map((row) => {
    const alike = rows.filter((r) => r !== row && label(r, 1) === label(row, 1));
    for (let parts = 1; parts <= 4; parts++) {
      if (alike.every((r) => label(r, parts) !== label(row, parts))) return label(row, parts);
    }
    return label(row, 4);
  });
}

/**
 * Upper bound on the roster the AI can disambiguate over. Was 10, which was a
 * SILENT INVENTORY CEILING: an agency with 11+ active listings had properties a
 * buyer could never select in chat, and the ceiling bit hardest on the largest
 * (highest-paying) accounts. 25 covers the realistic single-agent portfolio;
 * `buildDisambiguation` pages the RENDERED question so a 25-line WhatsApp wall
 * is never sent (see packages/conversation/src/disambiguate.ts).
 */
export const ACTIVE_ROSTER_LIMIT = 25;

/**
 * The agent's active, non-sample listings (oldest first), for multi-listing
 * disambiguation. Ordering MUST match the numbering the buyer is shown, so a
 * reply of "2" maps to the second entry here.
 */
export async function listAgentActiveListings(
  userId: string,
  limit = ACTIVE_ROSTER_LIMIT,
): Promise<ActiveListingSummary[]> {
  const scope = await resolveWorkspaceScope(userId);
  const rows = await db
    .select()
    .from(listings)
    .where(
      and(
        actorRecordPredicate(scope, listings),
        eq(listings.status, 'active'),
        eq(listings.isSample, false),
      ),
    )
    .orderBy(asc(listings.createdAt))
    .limit(limit);
  return rows.map(summary);
}

function summary(row: typeof listings.$inferSelect): ActiveListingSummary {
  const { id, addressPublicPart, neighborhood, propertyType, priceCents, currency } =
    projectPublic(row);
  return { id, addressPublicPart, neighborhood, propertyType, priceCents, currency };
}

/**
 * Every listing a buyer's words may name: all the agent's own, and the one the
 * thread is about, which may be a teammate's.
 */
export async function listingsToName(
  userId: string,
  current: string,
): Promise<ActiveListingSummary[]> {
  const own = await listAgentActiveListings(userId, 1000);
  if (own.some((row) => row.id === current)) return own;
  const [row] = await db.select().from(listings).where(eq(listings.id, current)).limit(1);
  return row ? [...own, summary(row)] : own;
}

/**
 * Match a buyer's disambiguation reply to one listing in the roster, or null.
 * Number reply ("2", "#2", "2.") → that 1-based entry, if the question showed it. Otherwise a case-insensitive
 * neighborhood/addressPublicPart that hits EXACTLY one entry. Ambiguous
 * or no match → null (caller asks again). Pure — no DB access.
 */
export function selectListingFromReply(
  text: string,
  roster: ActiveListingSummary[],
): string | null {
  const t = text.trim();
  const picked = pickedListingIndex(t, roster.length);
  if (picked !== undefined) return picked === null ? null : roster[picked]!.id;
  const hits = listingsNamedIn(t, roster);
  return hits.length === 1 ? hits[0]!.id : null;
}

const bare = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '');
const plain = (text: string) => bare(text).toLowerCase();

/** Words of an address that are no name: "the barrio" is any of them. */
const NO_NAME =
  /^(?:barrio|bairro|zona|calle|rua|avenida|street|road|avenue|lote|lot|piso|andar|floor|casa|depto|departamento|apto|apartamento|apartment|house|edificio|predio|torre|tower|unit|ph|centro|center|centre|downtown|local|oficina|office|km|ruta|route|norte|sur|sul|este|leste|oeste|north|south|east|west)$/;
/** "E", "West": which side of a street, often left out. */
const SIDE = '(?:n|s|e|w|ne|nw|se|sw|north|south|east|west)\\.? ';
const ROAD_WORD =
  / +(?:st|street|ave|avenue|rd|road|dr|drive|ln|lane|blvd|boulevard|ct|court|way|pl|place|cir|circle|ter|terrace|pkwy|parkway|hwy|highway|trl|trail|sq|square|cv|cove|aly|alley|loop)\.?$/;
/** "Av. Cabildo 2000, 3 B": the street and its number, as a buyer says it. */
function streetOf(
  address: string,
): { street: string; number: string | null; kind?: string } | null {
  const line = address
    .split(',')[0]!
    .replace(/^(?:av|avda|avenida|calle|c\/|rua|r|avenue|street|pasaje|pje|bulevar|boulevard|bv|blvd|alameda|al|travessa|praca|plaza)\.? +/, '')
    .trim();
  // "245 E 63rd St"
  const [, house, nth, kind] =
    new RegExp(`^(?:(\\d+)[a-z]? )?(?:${SIDE})?(\\d+(?:st|nd|rd|th))(?: (st|ave?)\\p{L}*)?(?!\\p{L})`, 'u').exec(line) ?? [];
  if (nth) {
    const kinds = kind === 'st' ? 'st|street' : kind ? 'ave?|avenue' : 'st|street|ave?|avenue';
    return { street: nth, number: house ?? null, kind: kinds };
  }
  const [, before, name, after] =
    /^(?:(\d+)[a-z]? +)?(.*?)(?: +(?:al +|n[ro°º.]* *)?(\d+)\D*)?$/.exec(line) ?? [];
  const street = (name ?? '')
    .replace(new RegExp(`^${SIDE}`), '')
    .replace(ROAD_WORD, '')
    .trim();
  return street.length > 2 && !NO_NAME.test(street) && /\p{L}/u.test(street)
    ? { street, number: before ?? after ?? null }
    : null;
}

/**
 * The listings whose area or public address stands in the text as whole words,
 * the address also by its street: "la de Cabildo", unless with another number.
 * "Palermo Soho" does not name one in "Palermo", nor "Barrio 10" one in
 * "Barrio 1". With `counts`, only where the words around the name satisfy it.
 */
export function listingsNamedIn(
  text: string,
  roster: ActiveListingSummary[],
  counts?: (before: string, after: string) => boolean,
): ActiveListingSummary[] {
  const said = plain(text);
  const found = roster.flatMap((listing) =>
    [listing.neighborhood, listing.addressPublicPart].flatMap((field) => {
      const name = plain(field ?? '').trim();
      if (!name) return [];
      const literal = (words: string) => words.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const at = field === listing.addressPublicPart ? streetOf(name) : null;
      const forms = [literal(name)];
      if (at) {
        const street = literal(at.street);
        if (at.number) {
          forms.push(`${street} (?:al )?${at.number}`, `${at.number} (?:${SIDE})?${street}`);
        }
        const elsewhere = `(?<!\\d (?:${SIDE})?)`;
        if (at.kind) {
          // "The 5th" alone is a day, "the 45th" and "the one on 5th" are not.
          forms.push(
            `(?<=(?<!\\p{L})(?:one|${NOUN}) (?:at|on) )${street}${NO_DAY}`,
            ...(parseInt(at.street) > 31 ? [`${elsewhere}${street}(?! floor)`] : []),
            `${elsewhere}${SIDE}${street}`,
            `${elsewhere}${street} (?:${at.kind})`,
          );
        } else {
          forms.push(`${elsewhere}(?:${SIDE})?${street}(?! (?:al )?\\d{2,})`);
        }
      }
      return forms.flatMap((form) =>
        [
          ...said.matchAll(new RegExp(`(?<![\\p{L}\\p{N}])${form}(?![\\p{L}\\p{N}])`, 'gu')),
        ]
          // Of "Miami Ave", "in Miami" is the city: a road is "on" Miami.
          .filter(
            (m) =>
              !at ||
              at.kind !== undefined ||
              m[0] !== at.street ||
              !ROAD_WORD.test(name.split(',')[0]!.trim()) ||
              !/(?<!\p{L})(?:in|to|from|around|visiting) (?:downtown )?$/u.test(said.slice(0, m.index)),
          )
          .map((m) => ({ listing, from: m.index, to: m.index + m[0].length })),
      );
    }),
  );
  const whole = found.filter(
    (a) =>
      !found.some(
        (b) => b.from <= a.from && b.to >= a.to && b.to - b.from > a.to - a.from,
      ),
  );
  return [
    ...new Set(
      whole
        .filter((hit) => !counts || counts(said.slice(0, hit.from), said.slice(hit.to)))
        .map((hit) => hit.listing),
    ),
  ];
}

const NOUN =
  'casa|depto|departamento|ph|propiedad|apto|apartamento|imovel|house|apartment|flat|home|property|place|studio|condo|loft|duplex|penthouse|townhouse|unit|listing|monoambiente|piso|oficina|terreno|chalet|cobertura|sobrado|kitnet|villa|townhome|cottage|bungalow|residence|inmueble|vivienda|lote|quinta|local|campo|cabana|ape';
const NOUNS =
  'casas|deptos|departamentos|propiedades|aptos|apartamentos|imoveis|houses|apartments|flats|homes|properties|places|opciones|opcoes|options|villas|townhomes|condos|listings|inmuebles|viviendas|lotes|quintas|locales|terrenos|oficinas|cabanas|imovel';
/** "Otro", with no "el" before it: any but the one of the chat. */
const ANOTHER = 'otr[ao]s?|outr[ao]s?|another|(?:a )?different|other';
const OF = '(?:de|del|da|do|en|em|na|no|in|on|at|of)';
const ARTICLE = '(?:(?:(?:la|el|the|a|o) )?(?:barrio|calle|rua|avenida|av\\.?|bairro) |(?:la|el|the) )?';
/** "Que está en", "que fica na" */
const THAT_IS = '(?:(?:que (?:esta|queda|fica|es|e)|that is|that\'s|located|ubicad[ao]|localizad[ao]) )?';
const VISIT =
  '(?<!\\p{L})(?:visitar|ver|conocer|conhecer|visit|see|view|tour|(?:visita|visit|viewing|showing|tour)(?: (?:a|al|ao|para|pra|en|em|na|no|for|of|to|in|at|del?|da|do))?) ';
/** "visitar la de", "see the house in": the visit is to this name. */
const VISIT_TO = new RegExp(
  `${VISIT}(?:(?:la|el|a|o|the|that) )?(?:(?:one|${NOUN}) )?${THAT_IS}(?:${OF} )?${ARTICLE}$`,
  'u',
);
/** "la de", "the one in", "la casa en": not "vivo en", "como" or "una casa en". */
const POINTS_AT = new RegExp(
  `(?<!\\p{L})(?:(?:la|el|a|o|one|that)|(?:la|el|al|del|a|o|na|no|da|do|the|that) (?:${NOUN})) ${THAT_IS}${OF} ${ARTICLE}$`,
  'u',
);
/** The listing of the chat, not "this Saturday" or "la que esta en". */
const THIS_ONE =
  /(?<!\p{L})(?:this (?:one|house|apartment|flat|home|property|place)|(?:d?est[ae])(?=\s*(?:[?.!,]|$|casa|depto|departamento|ph|propiedad|apto|apartamento|imovel|no|y|e|o|en (?:vez|lugar)|em vez|igual|mismo|mesmo)(?!\p{L})))/u;
/** "¿Dónde está?", also typed without the accent, is the verb. */
const IS_VERB = new RegExp(
  `está|(?<!\\p{L})(?:donde|dónde|onde|como|cómo|cuanto|cuánto|quanto|(?:en|em) (?:que|qué) \\p{L}+) esta(?! (?:${NOUN}))(?!\\p{L})`,
  'giu',
);
/** "Esta", "this one": the listing of the chat. */
export const namesThisOne = (text: string): boolean =>
  THIS_ONE.test(plain(text.normalize('NFC').replace(IS_VERB, ' ')));
/** Turned down, or seen already. "No sábado" is Portuguese for "on Saturday". */
const NOT_WANTED =
  /(?<!\p{L})(?:no(?! (?:sabado|domingo|(?:fim|final) de semana|feriado|dia|proximo|horario|periodo|comeco|inicio|fim|mes|bairro|centro|endereco|predio|local|almoco|apartamento|apto|imovel|condominio|edificio)(?!\p{L}))|not|nao|sin|without|don['’]?t|didn['’]?t|doesn['’]?t|instead|rather than|(?:en|em) vez|en lugar|ya (?:vi|vimos|fui|fuimos|visite|conoci|conozco)|ja (?:vi|vimos|fui|visitei|conheci|conheco)|already|saw|seen|visited)(?!\p{L})/u;
/** A "no" about the property, not about their Saturday. */
const DISLIKED =
  /(?<!\p{L})(?:gust\p{L}*|interes\p{L}*|convenc\p{L}*|sirv\p{L}*|quier\p{L}*|quer\p{L}*|gost\p{L}*|curt\p{L}*|like|want|love|es[ae](?! (?:dia|hora|semana))|ess[ae](?! (?:dia|hora|semana))|that one|it)(?!\p{L})/u;
/** "No me sirven esos horarios" */
const ABOUT_TIMES = /(?<!\p{L})(?:horarios?|horas?|dias?|fechas?|datas?|times?|slots?|days?|dates?)(?!\p{L})/u;
/** Where they live or what they own. */
const THEIRS = new RegExp(
  `(?<!\\p{L})(?:vivo|vivimos|moro|moramos|(?:i|we) (?:live|work)|living|trabajo|trabalho|vend(?:er|o|iendo|endo)|sell(?:ing)?|(?:mi|minha|meu|my|our|nuestr[ao]|noss[ao]) (?:${NOUN}))(?!\\p{L})`,
  'u',
);
/** "Las dos": the one of the chat is as good a start as the other. */
const BOTH = /(?<!\p{L})(?:las dos|los dos|ambas|ambos|as duas|os dois|both|all of them|todas|todos)(?!\p{L})/u;
/** "Cerca de Belgrano" is where something else is. */
const NEARBY =
  /(?<!\p{L})(?:cerca|lejos|proxim[ao]|perto|longe|near|close to|far|from|desde|vengo|venho)(?!\p{L})/u;
/** "Cerca de Palermo", "más que la de Palermo": said about another home. */
const BESIDE = new RegExp(
  '(?<!\\p{L})(?:(?:cerca|lejos|proxim[ao]|perto|longe|near|close|far|(?<!(?:one|home|house|flat|apartment|place) )from|desde|vengo|venho|distancia|distance|cuadras|quadras|blocks|minutos|minutes|km)(?: (?:to|from|a|al|ao))?|' +
    '(?:mas|mais|menos|mejor|melhor|peor|pior|more|less|better|worse)(?: [^.,;:!?\\n]*)? (?:que|than)|\\p{L}+er than) ' +
    `(?:${OF} )?(?:(?:la|el|a|o|the|that) )?(?:(?:one|${NOUN}) )?${THAT_IS}(?:${OF} )?${ARTICLE}$`,
  'u',
);
/** The listings a text is about, not those it measures another by. */
const spokenOf = (text: string, roster: ActiveListingSummary[]) =>
  listingsNamedIn(text, roster, (before) => !BESIDE.test(before));
/** "This one is too expensive", "más que esta": what they say of it is no wish. */
const PUTS_OFF =
  /(?<!\p{L})(?:too|demasiad[ao]|car[ao]|carisim[ao]|expensive|pricey|chic[ao]|pequen[ao]|small|lejos|longe|far|(?:que|than) (?:this one|d?est[ae]))(?!\p{L})/u;
/** "La otra", "the other one" */
const THE_OTHER =
  /(?<!\p{L})(?:(?:la|el|a|o) (?:otr[ao]|outr[ao])|(?:the|that|your) other(?: (?:one|house|apartment|flat|home|property|place))?|another one)(?! (?:dia|day|hora|time|horario|semana|week))(?!\p{L})/u;
/** "Otro departamento", "visitar otras", "something else": not the one of the chat. */
const SOME_OTHER = new RegExp(
  `(?<!\\p{L})(?:(?:${ANOTHER}) (?:one|ones|${NOUN}|${NOUNS})|(?:algun[ao]?|algum|alguma) (?:${ANOTHER})(?=\\s*(?:[?.!,]|$|p(?:ara|ra) (?:visitar|ver)))|(?:visitar|ver|conocer|conhecer|visit|see|tour) (?:algo|something|anything) (?:mas|mais|else|different)(?=\\s*(?:[?.!,]|$))|(?:algo (?:mas|mais)|(?:something|anything) (?:else|different)) (?:(?:p(?:ara|ra)|que (?:pueda|podamos|se pueda|eu possa|posso)|to|(?:that )?(?:i|we) (?:can|could|may|might)) (?:visitar|ver|conocer|conhecer|visit|see|tour))|(?:visitar|ver|conocer|conhecer|visit|see|tour|tenes|tienen?|tiene|tem|have) (?:${ANOTHER})(?=\\s*(?:[?.!,]|$)))(?!\\p{L})`,
  'u',
);
/** What follows "la de" or "the house in" and is no place. */
const NO_PLACE_WORDS = [
  // words that only lead on
  'the|la|el|los|las|le|que|qual|which|this|that|these|those|est[aeo]s?|ess[aeo]s?|es[aeo]s?|nest[ae]|ness[ae]|un[ao]s?|uma?s?|my|your|our|mi|tu|su|meu|minha|nuestr[ao]|algun[ao]?s?|algum[a]?s?|cualquier|qualquer|any|some|otr[ao]s?|outr[ao]s?|other|another|each|every|cada|tod[ao]s?|all',
  // when
  '(?:lun|mart|miercol|juev|viern)es|sabados?|domingos?|segunda|terca|quarta|quinta|sexta|feira|(?:mon|tues|wednes|thurs|fri|satur|sun)days?',
  'enero|febrero|marzo|abril|mayo|junio|julio|agosto|sep?tiembre|octubre|noviembre|diciembre|janeiro|fevereiro|marco|maio|junho|julho|setembro|outubro|novembro|dezembro|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec',
  'dias?|days?|hoy|hoje|today|ayer|ontem|manana|amanha|tomorrow|manha|tarde|tardecita|noche|noite|semanas?|weeks?|weekends?|week|mes|months?|ano|year|fin|fim|final|finde|end|morning|afternoon|evening|night|noon|midday|mediodia|horas?|horarios?|time|hour|periodo|inicio|comeco|principio|primeros|primeiros|mediados|meados|feriados?|holidays?|navidad|natal|new years?|christmas|vacaciones|ferias|vacations?|proxim[ao]s?|next|siguiente|seguinte|antes|before|after|despues|depois|temprano|cedo|early|late|breve|cuanto|quanto|seguida|soon|once|transcurso|curso|decorrer|algun|momento|moment',
  // how, and with whom
  'person|persona|pessoa|privado|private|forma|maneira|manera|modo|grupo|group|familia|family|pareja|casal|parte|part|caso|case|general|geral|mano|video|videollamada|zoom',
  // which one, but no place
  'english|ingles|spanish|espanol|castellano|portugues|portuguese|maps?|marketplace|airbnb|idealista|trulia|linkedin|tiktok|youtube|telegram|mls|craigslist|compass|properati|remax|century|quinto ?andar|viva ?real|lamudi|inmuebles|trovit|streeteasy|hotpads|clasificados|dubizzle|property ?finder|facetime|skype|teams|meet|thanksgiving|easter|pascuas?|pascoa|carnaval|zonaprop|argenprop|mercado ?libre|zillow|redfin|realtor|bayut|imovelweb|zap|olx|google|internet|facebook|inmobiliaria|imobiliaria|agencia|agency|barrio|bairro|zona|area|ciudad|cidade|city|centro|center|detalle|detalhe|detail|compania|companhia|company|total|realidad|real|vivo|verdad|short|coming|foot|earliest|spring|summer|autumn|fall|winter|verano|invierno|otono|primavera|verao|inverno|outono|mon|tues?|wed|thu(?:rs)?|fri|sat|sun|fotos?|photos?|pictures?|links?|enlace|avisos?|anuncios?|ads?|listing|publicacion|publicacao|post|web|site|sitio|pagina|page|instagram|facebook|whatsapp|venta|venda|alquiler|aluguel|renta|sale|rent|oferta|offer|question|cuestion|questao|construccion|construcao|pozo|planta|excelente|excellent|buen[ao]?s?|bom|boa|good|great|perfect[ao]?|otimo|muy|muito|very|abajo|arriba|baixo|cima|al lado|esquina|corner|corriente|lujo|luxo|dos|tres|cuatro|cinco|dois|duas|quatro|two|three|four|five|ustedes|usted|voces?|you',
];
const NO_PLACE = `(?!(?:${NO_PLACE_WORDS.join('|')})(?!\\p{L}))`;
/** "Las" Cañitas, "Boa" Viagem, "Spring" Street: a name may begin with any but a date. */
const PLACE_BEGINS = `(?=(?!(?:${NO_PLACE_WORDS.slice(1, 4).join('|')})(?!\\p{L}))\\p{L}{3,})`;
const PLACE = `(?=${NO_PLACE}\\p{L}{3,})`;
/** Follows a visit or a place word without being a place. */
const NO_NAME_NOW = `(?!(?:${NOUN}|${NOUNS}|with|con|com|when|cuando|quando|please|thanks?|gracias|obrigad[ao]|por|porfa|hello|hola|ola)(?!\\p{L}))`;
/** "The one on 5th", with no day or hour after it. */
const NO_DAY = '(?=$|[.,;:!?]| (?:still|instead|is|and|that|which|you)(?!\\p{L}))';
/** "120 W 45th", "63rd Street" */
const NTH_STREET =
  `(?=\\d{1,6}[a-z]? (?:${SIDE})?\\d+(?:st|nd|rd|th)(?!\\p{L})|(?:${SIDE})?\\d+(?:st|nd|rd|th) (?:st|street|ave?|avenue|rd|road|blvd|terrace|place|pl|court|ct)(?!\\p{L})|${SIDE}\\d+(?:st|nd|rd|th)(?!\\p{L})|(?:3[2-9]|[4-9]\\d|[12]\\d\\d)(?:st|nd|rd|th)(?!\\p{L}| floor)|(?<=(?<!\\p{L})(?:one|${NOUN}) (?:at|on) )\\d+(?:st|nd|rd|th)${NO_DAY})`;
/** "Visitar la de recoleta", "¿Tenés algo en recoleta?": a place, also in small letters. */
const PLACE_ASKED = [
  new RegExp(
    `${VISIT}(?:(?:(?:la|el|a|o|the|that) )?(?:one|${NOUN})|la|el|a|o) ${THAT_IS}${OF} ${ARTICLE}${PLACE}`,
    'gu',
  ),
  new RegExp(
    `(?<!\\p{L})(?:(?:algo|alguna?|alguno|something|anything) |(?:una?|uma?|an?|any|some|alguna?|algum|alguma|${ANOTHER}) (?:${NOUN}|${NOUNS}) |(?:${NOUNS}) )${THAT_IS}(?:en|em|no|na|in|on|at|por|near|cerca de|perto de) ${ARTICLE}${PLACE}`,
    'gu',
  ),
];
/** With its capital a name is one anywhere: "your 2 bedroom house in Recoleta". */
const PLACE_NAMED = [
  new RegExp(
    `(?<!\\p{L})(?:(?:${NOUN}|${NOUNS})(?: (?:de|with|com|con) \\d+ \\p{L}+| \\p{L}+)?|la|el|a|o|one|that) ${THAT_IS}${OF} ${ARTICLE}${PLACE_BEGINS}`,
    'gu',
  ),
  // "The apartment you have in Recoleta", "el depto que publicaste en Recoleta"
  new RegExp(
    `(?<!\\p{L})(?:in|at|on|en|em|na|no) ${ARTICLE}(?:\\d{1,6}[a-z]? (?:${SIDE})?)?${PLACE_BEGINS}`,
    'gu',
  ),
  // "Visitar Recoleta", "una visita en Libertador 4500"
  new RegExp(
    `${VISIT}${ARTICLE}${PLACE_BEGINS}`,
    'gu',
  ),
  // "Visit 45 Main Street", "the house at 45 Main Street"
  new RegExp(
    `(?:${VISIT}|(?<!\\p{L})(?:at|in|on|of|en|em|de|no|na) )(?:the )?\\d{1,6}[a-z]? (?:${SIDE})?${PLACE_BEGINS}`,
    'gu',
  ),
  // "The Recoleta apartment"
  new RegExp(
    `(?<!\\p{L})(?:the|that|your) (?!(?:same|other|first|second|third|last|open|new|whole|${NOUN})(?!\\p{L}))${PLACE_BEGINS}(?=\\p{L}+(?: \\p{L}+)? (?:one|${NOUN})(?!\\p{L}))`,
    'gu',
  ),
];
const PLACE_NTH = new RegExp(
  `(?:${VISIT}|(?<!\\p{L})(?:at|in|on|of) )(?:the )?(?:(?:one|${NOUN}) (?:at|in|on) )?${NTH_STREET}`,
  'gu',
);
/** Where they are or go, and not what they want to see. */
const THEY_ARE = new RegExp(
  "(?<!\\p{L})(?:estoy|estamos|soy|somos|estou|sou|estare|estaremos|(?:voy|vamos|vou) (?:a )?estar|(?:i'?m|i am|we'?re|we are|(?:i|we)(?:'?ll| will) be) (?:(?:now |currently |based |staying |back )?(?:in|at|on|from)|visiting)|based|staying|llego|llegamos|viaj\\p{L}*|mud\\p{L}*|chego|moving|relocat\\p{L}*|travel\\p{L}*|arriv\\p{L}*|fly\\p{L}*|naci|nasci|born|hotel|reunion|reuniao|meeting)(?!\\p{L})",
  'u',
);
/** "Estoy interesada en el depto de", "I'm in love with the house in" */
const theyAre = (clause: string): boolean => {
  const m = THEY_ARE.exec(clause);
  return m !== null && !WANT_IT.test(clause.slice(m.index + m[0].length));
};
const WANT_IT = new RegExp(
  `(?<!\\p{L})(?:interes\\p{L}*|busca\\p{L}*|procura\\p{L}*|love|visitar|conocer|conhecer|see|tour|${NOUN})(?!\\p{L})`,
  'u',
);
/** "Ya vi la de Recoleta", "no me gusta la de". "I saw your house in" is why they write. */
const DONE_WITH = new RegExp(
  NOT_WANTED.source.replace('already|saw|seen|visited', 'already|visited'),
  'u',
);
const ROAD =
  /^\p{L}+(?: \p{L}+){0,2} (?:st|street|ave?|avenue|rd|road|dr|drive|ln|lane|blvd|boulevard|ct|court|way|pl|place|cir|circle|ter|terrace|pkwy|parkway|hwy|highway|beach|island)(?!\p{L})|^broadway/u;
const COMMON = new RegExp(`^${NO_PLACE}${NO_NAME_NOW}`, 'u');
/** Whether a place name begins here, by its capitals. */
function isName(written: string, before: string): boolean {
  if (!/^\p{Lu}/u.test(written)) return false;
  const words = written.toLowerCase();
  // "On Craigslist", "on Memorial Day": in English only a road is "on".
  if (/ on $/.test(before) || before === 'on ') {
    if (!ROAD.test(words)) return false;
  }
  if (COMMON.test(words) || /^cent(?:ro|er)(?!\p{L})/u.test(words)) return true;
  const [, next] = /^\p{L}+ (\p{Lu}.*)/su.exec(written) ?? [];
  return next !== undefined && COMMON.test(next.toLowerCase());
}
/** The places a buyer names, to visit, where none of the listings is. */
function unknownPlaces(text: string, roster: ActiveListingSummary[]): string[] {
  const written = bare(text);
  const said = written.toLowerCase();
  // All in capitals, a capital says nothing.
  const capitals = written.length === said.length && /\p{Ll}/u.test(written);
  const found = [
    ...[...PLACE_ASKED, PLACE_NTH].flatMap((re) => [...said.matchAll(re)]),
    ...(capitals ? PLACE_NAMED.flatMap((re) => [...said.matchAll(re)]) : []).filter((m) =>
      isName(written.slice(m.index + m[0].length), m[0]),
    ),
  ];
  return found.flatMap((m) => {
    const at = m.index + m[0].length;
    const before = said.slice(0, at);
    // "Vivo en una casa en Recoleta", "ya vi la de Recoleta"
    const clause = before.split(CLAUSE_END).at(-1)!.replace(/ no (?:barrio )?$/, ' ');
    if (theyAre(clause) || [THEIRS, DONE_WITH].some((re) => re.test(clause)) || BESIDE.test(before)) return [];
    const place = said.slice(at);
    // With its number: ours may be another one of that street.
    const number = new RegExp(`\\d+[a-z]? (?:${SIDE})?$`).exec(before)?.[0] ?? '';
    const known =
      listingsNamedIn(said, roster, (lead) => [at, at - number.length].includes(lead.length))
        .length > 0;
    return known ? [] : [/^[\p{L}\p{N}]+/u.exec(place)![0]];
  });
}
const CLAUSE_END = /[.,;:!?\n]|(?<!\p{L})(?:y|e|and|pero|mas|but)(?!\p{L})/u;

/** They went back to the listing of the chat after we proposed others. */
export const backToCurrent = (
  since: string[],
  roster: ActiveListingSummary[],
  current: string,
  suggested: string[],
): boolean =>
  since.some((text) => {
    if (namesThisOne(text)) return true;
    const named = spokenOf(text, roster);
    return (
      named.some((r) => r.id === current) && !named.some((r) => suggested.includes(r.id))
    );
  });

/**
 * The one other listing a buyer asks to visit, when their words leave no doubt.
 * `suggested` are the ones we proposed last: they decide between several in the
 * same area, and a visit asked for without a name is to the one we proposed
 * `justNow`; after other replies it may be to the one of the chat as well.
 * Several when it could be any of them: ask. None when it is the current one.
 */
export function otherListingsMeant(
  text: string,
  roster: ActiveListingSummary[],
  current: string,
  suggested: string[],
  justNow = true,
): string[] {
  const proposed = roster.filter((r) => suggested.includes(r.id));
  const others = proposed.filter((r) => r.id !== current);
  const all = roster.filter((r) => r.id !== current);
  const ids = (rows: ActiveListingSummary[]) => [...new Set(rows.map((r) => r.id))];
  /** Any of these, or the one of the chat: the buyer knows. */
  const ask = (rows: ActiveListingSummary[]) =>
    rows.length > 0 ? [...ids(rows), current] : [];
  const names = (r: ActiveListingSummary) =>
    [r.neighborhood, r.addressPublicPart].map((f) => plain(f ?? '').trim()).filter(Boolean);
  const alike = (a: ActiveListingSummary, b: ActiveListingSummary) =>
    names(a).some((name) => names(b).includes(name));
  const own = roster.find((r) => r.id === current);
  /** They named the one of the chat. Did they mean one we proposed, or name another? */
  const currentAmong = (fit: ActiveListingSummary[]) =>
    ask(
      fit.filter(
        (r) => r.id !== current && (proposed.includes(r) || !own || !alike(r, own)),
      ),
    );
  /** Of several in the same area, the ones we proposed. */
  const narrowed = (fit: ActiveListingSummary[]) => {
    const among = fit.filter((r) => proposed.includes(r));
    return among.length > 0 && fit.every((r) => alike(r, fit[0]!)) ? among : fit;
  };

  const said = plain(text);
  const thisOne = namesThisOne(text);
  const doubtful = thisOne || [NOT_WANTED, THEIRS].some((re) => re.test(said));
  // What they ask to visit decides, whatever else they speak of.
  const toVisit = listingsNamedIn(
    text,
    roster,
    (before, after) =>
      VISIT_TO.test(before) &&
      // "Visitar a casa no Belgrano": the one in Belgrano.
      !NOT_WANTED.test(before.split(CLAUSE_END).at(-1)!.replace(/ no (?:barrio )?$/, ' ')) &&
      // "Instead" after the name speaks for it: "see the one in X instead".
      !/(?<!\p{L})already(?!\p{L})/u.test(after.split(CLAUSE_END)[0]!),
  );
  if (toVisit.length === 0) {
    // "La de Recoleta", where we have none, or not under that name.
    const unknown = unknownPlaces(text, roster);
    // "I want a home in Miami. Can I tour this one?"
    const toThisOne = said
      .split(/[.;:!?\n]/)
      .some(
        (part) =>
          namesThisOne(part) &&
          detectViewingIntent(part) &&
          ![NOT_WANTED, PUTS_OFF].some((re) => re.test(part)) &&
          !unknown.some((place) => part.includes(place)),
      );
    if (unknown.length > 0 && !toThisOne) {
      const partly = all.filter((r) => names(r).some((n) => unknown.some((u) => n.includes(u))));
      return all.length > 0 ? ids([...partly, ...(own ? [own] : []), ...others, ...all]) : [];
    }
  }
  // "Me gustó Belgrano, ¿se puede visitar?": it is among those we proposed.
  const mentioned = spokenOf(text, roster);
  const elsewhere = mentioned.filter((r) => r.id !== current);
  if (toVisit.length === 0 && (THE_OTHER.test(said) || SOME_OTHER.test(said))) {
    if (THE_OTHER.test(said) && elsewhere.length === 0 && others.length === 1 && justNow) {
      return ids(others);
    }
    const which = [...elsewhere, ...others];
    return ask(which.length > 0 ? which : all);
  }
  const named =
    toVisit.length > 0 || doubtful
      ? toVisit
      : listingsNamedIn(
          text,
          roster,
          (before) => POINTS_AT.test(before) && !BESIDE.test(before),
        );
  if (named.length > 0) {
    // "The house in X is nice. I like the one in Y, can I visit?"
    const besides = mentioned.filter((r) => !named.some((n) => n === r || alike(n, r)));
    if (toVisit.length === 0 && besides.length > 0) return ask([...named, ...besides].filter((r) => r.id !== current));
    return named.some((r) => r.id === current) ? currentAmong(named) : ids(narrowed(named));
  }

  if (thisOne) {
    // Said of the one of the chat, but not that it is the one to visit.
    const inDoubt =
      elsewhere.length > 0 || [NOT_WANTED, THEIRS, PUTS_OFF].some((re) => re.test(said));
    return inDoubt ? ask([...elsewhere, ...others]) : [];
  }
  // Of two we proposed, "both" are those and not the one of the chat.
  if (BOTH.test(said) && others.length < 2) return [];
  // "Vivo en Palermo" does not ask for the one there.
  if (!THEIRS.test(said) && mentioned.some((r) => r.id === current)) return currentAmong(mentioned);
  // "No gracias", "Belgrano me queda lejos", "no el de Belgrano"
  const turnedDown = said.split(CLAUSE_END).some((part, at) => {
    if (PUTS_OFF.test(part)) {
      // "Esta es muy cara" is why they want the other.
      return (
        !/(?<!\p{L})(?:d?est[ae]|this)(?!\p{L})/u.test(part) &&
        !listingsNamedIn(part, roster).some((r) => r.id === current)
      );
    }
    if (!NOT_WANTED.test(part) || ABOUT_TIMES.test(part)) return false;
    return (
      DISLIKED.test(part) ||
      detectViewingIntent(part) ||
      listingsNamedIn(part, roster).length > 0 ||
      (at === 0 && part.trim().split(/\s+/).length <= 3)
    );
  });
  // Is it the one we proposed or the one before? They know.
  if (turnedDown || (mentioned.length > 0 && THEIRS.test(said))) return ask([...elsewhere, ...others]);
  if (mentioned.length === 0) return justNow ? ids(others) : ask(others);
  const fit = narrowed(mentioned);
  if (fit.every((r) => proposed.includes(r))) return ids(fit);
  // Named in words we do not know: ask, rather than offer the one of the chat.
  return NEARBY.test(said) ? [] : ask(mentioned);
}

/**
 * KB-1: extract the machine-parseable listing token `[#<slug>]` injected into
 * the wa.me prefill on the public listing page. Slugs are kebab-case lowercase
 * (created by `slugify` in @reeltor/listings), 1-64 chars. Returns the first
 * bracketed token's slug (sans `[#` `]`) or null. Pure — no DB access.
 */
export function extractListingSlugFromText(text: string): string | null {
  const m = text.match(/\[#([a-z0-9][a-z0-9-]{0,62}[a-z0-9]?)\]/i);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * Web→WhatsApp handoff: extract the `[~<token>]` web-session reference the
 * chat widget appends to its "Continue on WhatsApp" prefill. The token is a
 * prefix of the buyer's own web-chat sessionId (a bearer value already in
 * their localStorage — embedding it leaks nothing they don't hold), and the
 * recorder uses it to adopt the anonymous web conversation when no
 * phone-keyed lead exists. Pure — no DB access.
 */
export function extractWebSessionRefFromText(text: string): string | null {
  const m = text.match(/\[~([a-z0-9][a-z0-9-]{3,35})\]/i);
  return m ? m[1]!.toLowerCase() : null;
}

/**
 * A buyer may ask about any listing of the workspace: a teammate's too, since
 * a thread and its listing can have different agents.
 */
const inWorkspace = (scope: WorkspaceScope): SQL =>
  scope.kind === 'organization'
    ? eq(listings.orgId, scope.orgId)
    : actorRecordPredicate(scope, listings);

/**
 * KB-1: resolve a listing slug to its id, scoped to this agent's workspace and
 * only when the listing is active. A slug that is somebody else's, inactive, or
 * does not exist returns null so the caller falls back to the
 * disambiguate-or-escalate path. Never throws on a miss.
 */
export async function resolveListingIdFromSlug(
  userId: string,
  slug: string,
): Promise<string | null> {
  const scope = await resolveWorkspaceScope(userId);
  const [row] = await db
    .select({ id: listings.id })
    .from(listings)
    .where(
      and(
        inWorkspace(scope),
        eq(listings.slug, slug),
        eq(listings.status, 'active'),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * The single source of truth for "which listing is this conversation about?".
 *
 * Resolution order (Decision C — single-listing anchoring + disambiguation):
 *   1. If the conversation is anchored (convListingId non-null) and that row is
 *      still active and non-sample, return it.
 *   2. Otherwise count the agent's ACTIVE listings:
 *      - exactly 1  → return it (safe single-listing fallback).
 *      - 0 or >1    → return null, which makes the caller escalate to the
 *        agent instead of guessing the wrong property.
 *
 * Both createDrizzleConversationLookup (the AI context) and
 * createDrizzleContextLabel (the escalation summary label) call this so the
 * fallback semantics can never drift between the two paths.
 */
export interface ResolvedListing {
  id: string;
  slug: string;
  addressPublicPart: string | null;
}

export async function resolveConversationListing(
  userId: string,
  convListingId: string | null,
): Promise<ResolvedListing | null> {
  const scope = await resolveWorkspaceScope(userId);
  if (convListingId) {
    // The anchor must clear the SAME bar as a freshly-resolved listing:
    // active + non-sample. Demo listings are intentionally allowed here: the AI
    // answers about them, while excludeSamplesAndDrafts is the stricter PUBLIC
    // surface predicate. A status change to sold/rented/pending/held does NOT
    // null the conversation FK (only a hard DELETE does), so without this filter
    // a stale anchor would keep grounding the AI on an off-market property and
    // bill the agent per reply.
    const [row] = await db
      .select({
        id: listings.id,
        slug: listings.slug,
        addressPublicPart: listings.addressPublicPart,
      })
      .from(listings)
      .where(
        and(
          eq(listings.id, convListingId),
          inWorkspace(scope),
          eq(listings.status, 'active'),
          eq(listings.isSample, false),
        ),
      )
      .limit(1);
    if (row) return row;
    // Anchor no longer resolves (deleted, or no longer active/non-sample) —
    // fall through to the active-listing rule below.
  }

  // limit(2) keeps the ambiguity check O(1): we only need to know whether the
  // count is exactly 1.
  //
  // is_sample is excluded: the onboarding sample listing is usually seeded
  // status='active' but lands as `draft` instead at a full workspace
  // (settleActiveListingSlot in sample-listing-seeder.ts) — either way it is
  // hidden from every public surface (services.ts), so this exclusion is
  // unaffected. Counting it here makes an agent with ONE real active
  // listing look like ">1 active", so the conversation never anchors and every
  // buyer message escalates before the AI runs. Demo listings are intentionally
  // allowed here too: the AI answers about them; excludeSamplesAndDrafts is the
  // stricter PUBLIC-surface predicate. The anchored branch above applies this
  // same active + non-sample bar, so a stale anchor (sold, rented, or the sample
  // fixture) consistently falls through to this rule rather than grounding the
  // AI on an off-market property.
  const active = await db
    .select({
      id: listings.id,
      slug: listings.slug,
      addressPublicPart: listings.addressPublicPart,
    })
    .from(listings)
    .where(
      and(
        actorRecordPredicate(scope, listings),
        eq(listings.status, 'active'),
        eq(listings.isSample, false),
      ),
    )
    .orderBy(asc(listings.createdAt))
    .limit(2);

  if (active.length === 1) return active[0]!;
  return null;
}
