import { segments } from './pasted-amounts';
import type { ScrapedListing } from './types';

type PropertyType = NonNullable<ScrapedListing['propertyType']>;
type Kinds = Array<[RegExp, PropertyType]>;

const DWELLINGS: Kinds = [
  [/(?<!\p{L})(?:apartments?|apts?|flats?|condos?|condominiums?|lofts?|penthouses?|studios?|estudio(?= en (?:venta|alquiler))|departamentos?|deptos?|dptos?|depas?|apartamentos?|aptos?(?!\s+(?:cr[ée]dito|para(?! (?:alugar|venda|loca))|profesional|prof|banco|todo|mascotas|uso|infonavit))|monoambientes?|[áa]ticos?|kitnets?|semipisos?|(?<!\d[ºª°o]?\s*)pisos?(?![^\S\n]+(?:\d{1,2}(?!\d|\s*(?:hab|dorm|rec|m[²2]))|de\s+(?!\d)|alto|bajo)))(?!\p{L})/iu, 'apartment'],
  [/(?<!\p{L})(?:(?<!(?:open|dream|full|boat|guest|power) )houses?|villas?|town ?(?:house|home)s?|bungalows?|cottages?|casas?|chalets?|sobrados?|(?:single[- ]family|family|detached|mobile|ranch|story|bedroom|bed|br|bd)s? homes?|homes? for (?:sale|rent))(?!\p{L}|[- ]style)/iu, 'house'],
];
/** "Welcome home", "la casa de tus sueños": they count when nothing better is named. */
const HOME = /(?<!\p{L}|shared )homes?(?! office)(?!\p{L})/iu;
const SLOGAN =
  /(?<!\p{L})(?:(?:welcome|dream|first|next|perfect|forever|holiday|vacation|second|new) homes?(?: for (?:sale|rent))?|(?:casa|hogar) (?:de (?:tus|sus|mis) sue[ñn]os|dos (?:seus )?sonhos)|(?:tu|su|sua|nueva|nova|primer|primera|primeira|en|em) (?:(?:pr[óo]xim|nuev|nov|primer|primeir|futur)a? )?casa(?! (?:en (?:venta|alquiler|renta)|à venda|a la venta|for))|casa propia|casa pr[óo]pria|(?:la )?casa que (?:busc|so[ñn]|quer|necesit)\p{L}*|minha casa,? minha vida|(?:bienvenid|bem[- ]?vind)\p{L}+ a (?:tu |su |sua )?casa)(?!\p{L})/giu;

/** "Villa Urquiza", "VILLA LUGANO", "Villas del Mesón": neighborhoods, not villas. */
const VILLA_PLACE =
  /(?<!\p{L})(?:[Vv]illas?|VILLAS?)\s+(?:(?:de|del|la|las|los|el|DE|DEL|LA|LAS|LOS|EL)\s+)*(?!(?:EN|CON|DE|PARA|SIN|VENTA|ALQUILER|RENTA|NUEVA|MODERNA|INDEPENDIENTE|ADOSADA|DUPLEX|FOR|IN|WITH)(?!\p{L}))\p{Lu}[\p{L}'’]*/gu;
/** "in Flat Rock", "en Casa Blanca": two capitalised words after "in" are a place. */
/** "18 Lofts Lane", "off House Ave." */
const STREET = /(?:\p{Lu}\p{Ll}+\s+){1,3}(?:Lane|Ln|Street|St|Road|Rd|Avenue|Ave|Drive|Dr|Court|Ct|Circle|Cir|Way|Boulevard|Blvd|Mews|Place|Terrace)(?!\p{L})/gu;
const PLACE = /(?<!\p{L})(?:[Ii]n|[Ee]n|[Ee]m|[Aa]t|[Nn]ear)\s+\p{Lu}\p{Ll}+\s+\p{Lu}\p{Ll}+/gu;
const PIN = /📍/u;
const PIN_LINE = /📍[^\n|·•]*/gu;
const NAMED_AFTER_VILLA = new Set(['AR', 'ES', 'MX']);

/** These name the thing for sale only where a line or sentence starts with them, or nearly. */
const PREMISES: Kinds = [
  [/(?<!\p{L})(?:land|lots?|terrenos?|lotes?|parcelas?|plots?)(?!\p{L}|\s*:|\s+(?:size|area))/iu, 'land'],
  [/(?<!\p{L})(?:warehouse|bodega|galp[óo]n|galp[ãa]o|nave industrial)(?!\p{L})/iu, 'warehouse'],
  [/(?<!\p{L})(?:(?<!home |near )office|oficinas?|sala comercial|escrit[óo]rio)(?!\p{L})/iu, 'office'],
  [/(?<!\p{L})(?:commercial|comercial|local(?!\s+(?:shop|school|amenit|market|transport|area|bus|park|cafe|restaurant)))(?!\p{L})/iu, 'commercial'],
];
const OFFERED = /^\p{L}+\s+(?:for sale|for rent|en venta|en alquiler|[àa] venda)/iu;
const SOLD = /(?:venta|alquiler|renta|venda|aluguel)\s+(?:de|do|da)\s+$/iu;
const BESIDE_LOT = /(?<!\p{L})(?:acres?|corner|large|big|huge|parking|a|ft|feet|sqft|m2|m²|de|con|with)\s+$/iu;

function first(kinds: Kinds, within: string): { index: number; type: PropertyType } | undefined {
  let best: { index: number; type: PropertyType } | undefined;
  for (const [re, type] of kinds) {
    const index = within.search(re);
    if (index >= 0 && (!best || index < best.index)) best = { index, type };
  }
  return best;
}

/** The first kind of dwelling named; a lot or an office only when that is what is offered. */
export function inferPropertyType(
  raw: string,
  opts: { beds?: number; market?: string | null } = {},
): ScrapedListing['propertyType'] {
  if (PIN.test(raw)) {
    // "📍 200 Condo Way" is where it is, unless nothing else names the type.
    return inferPropertyType(raw.replace(PIN_LINE, ' '), opts) ?? inferPropertyType(raw.replaceAll('📍', ' '), opts);
  }
  // "PH" is a kind of house in Argentina and a penthouse elsewhere.
  const dwellings: Kinds = [...DWELLINGS, [/(?<!\p{L})PH(?!\p{L})/u, opts.market === 'AR' ? 'ph' : 'apartment']];
  const spanish =
    NAMED_AFTER_VILLA.has(opts.market ?? '') || /(?<!\p{L})(?:venta|vendo|vende|alquil[eo]r?|alquila|renta|ambientes|rec[áa]maras)(?!\p{L})/iu.test(raw);
  const text = (spanish ? raw.replace(VILLA_PLACE, ' ') : raw).replace(STREET, ' ').replace(PLACE, ' ').replace(SLOGAN, ' ');
  const fallback = () => (HOME.test(raw) || SLOGAN_HOUSE.test(raw) ? 'house' : undefined);

  const title = text.trim().split('\n')[0]!;
  const premises = opts.beds == null ? first(PREMISES, title) : undefined;
  const titleHome = first(dwellings, title);
  const beside = (within: string, index: number) =>
    BESIDE_LOT.test(within.slice(0, index)) &&
    !SOLD.test(within.slice(0, index)) &&
    !OFFERED.test(within.slice(index));
  if (premises && !beside(title, premises.index) && !(titleHome && titleHome.index < premises.index)) {
    return premises.type;
  }
  const dwelling = first(dwellings, text);
  if (dwelling || opts.beds != null) return dwelling?.type ?? fallback();
  for (const { text: segment } of segments(text)) {
    const named = first(PREMISES, segment);
    if (
      named &&
      /^[^\p{L}]*(?:\p{L}+\s+)?$/u.test(segment.slice(0, named.index)) &&
      !beside(segment, named.index) &&
      !/^\p{L}+\s+(?:de\s+)?\d/u.test(segment.slice(named.index))
    ) {
      return named.type;
    }
  }
  return fallback();
}

const SLOGAN_HOUSE = /(?<!\p{L})casa(?!\p{L})/iu;
