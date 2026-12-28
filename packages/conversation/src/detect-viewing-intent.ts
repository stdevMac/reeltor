import { detectConfidentialIntent } from './detect-confidential-intent';
import { detectHumanIntent } from './detect-human-intent';
import { asksForMedia, detectPhotoIntent } from './detect-media-intent';

/**
 * Deterministic viewing-intent detection, mirroring detect-human-intent.ts.
 *
 * Runs BEFORE the LLM so a buyer asking to see a property always triggers
 * the scheduling flow, regardless of model confidence. Covers EN, ES, and PT
 * phrasing. Only affirmative request patterns match — a generic question like
 * "what is the price?" must not trigger.
 */

const HOME_EN =
  'home|house|apartment|apt|flat|condo|unit|place|property|studio|loft|townhouse|townhome|duplex|penthouse|villa|room|office|land|lot|cottage|bungalow';
const HOME_ES =
  'casa|casita|depto|dpto|depa|departamento|piso|inmueble|propiedad|ph|apartamento|monoambiente|loft|estudio|duplex|dúplex|chalet|quinta|terreno|lote|local|oficina|cochera|vivienda|unidad|lugar|cabaña|galp[oó]n';
const HOME_PT =
  'casa|im[oó]vel|apartamento|apto|ap[eê]|ap|cobertura|sobrado|kitnet|studio|est[uú]dio|loft|flat|terreno|sala|loja|propriedade|unidade|lugar|local|ch[aá]cara|s[ií]tio';
/** "Se puede ver", "dá pra ver": but not "el plano", "más fotos" or "si acepta mascotas". */
const NOT_A_THING =
  '(?!\\s+(?!(?:a\\s+las?\\s+(?:\\d|una(?!\\p{L})|tarde|ma[nñ]ana|noche|siesta)|a\\s+eso|a\\s+partir|a\\s+[uú]ltima|en\\s+(?:estos|unos|breve|alg[uú]n|cualquier)|(?:si|se)\\s+(?:voy|paso|vamos)|(?:la|el|o|a)\\s+(?:de|del|d[ao]s?)(?!\\p{L})|(?:la|el)\\s+que\\s+(?:est|qued|tien|publi)|(?:o|a)\\s+que\\s+(?:fica|est[aá]|tem)(?!\\p{L})|(?:(?:en )?(?:el|la|los|las|este|esta)|o|a|os|as|no|na|nos|nas|est[ea])\\s+(?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bados?|domingos?|fin|finde|fim|final|parte|d[ií]a|semana|tarde|ma[nñ]ana|manh[aã]|pr[oó]xim\\p{L}+|segunda|ter[cç]a|quarta|quinta|sexta|\\d)))(?:el|la|los|las|un|una|m[aá]s|alg[uú]n\\p{L}*|otr[ao]s?|en|si|qu[eé]|cu[aá]\\p{L}+|d[oó]nde|o|a|os|as|um|uma|mais|outr[ao]s?|no|na|se|onde|quanto)(?!\\p{L}))';

/** To see a home, in the words that also say other things: "ver", "see", "view". */
const TO_SEE = [
  `(?<!\\p{L})(?:see|view)\\s+(?:(?:the|your|this|that)\\s+)(?:\\p{L}+\\s+)?(?:${HOME_EN})(?!\\p{L})`,
  '(?<!\\p{L})view (?:it|this|this one)(?!\\p{L})',
  '(?<!\\p{L})(?:show (?:it|this|this one)|(?:take|have|get) a (?:\\p{L}+ )?look|look around|look at it|check (?:it|the (?:house|place|apartment|property)) out|check out (?:it|the|this|your))(?!\\p{L})',
  '(?<!\\p{L})(?:come|stop|drop|swing|pop)\\s+(?:by|over|round|around|see|and see)(?!\\p{L})',
  '(?<!\\p{L})(?:in person|walk-?through|take a look at (?:it|the|this|your))(?!\\p{L})',
  `(?<!\\p{L})(?:show\\s+(?:me|us)|(?:to|you|someone|anyone)\\s+show)\\s+(?:the|your|this|that)\\s+(?:${HOME_EN})(?!\\p{L})`,
  `(?<!\\p{L})ver\\s+(?:el|la|tu|su|est[ae]|es[ae])\\s+(?:\\p{L}+\\s+)?(?:${HOME_ES})(?!\\p{L})`,
  `(?<!\\p{L})(?:se\\s+(?:pued[ea]n?|podr[ií]an?)|se\\s+l[ao]s?\\s+(?:puede|podr[ií]a)|(?:lo|la|los|las)\\s+(?:puedo|podemos|podr[ií]a|podr[ií]amos|quiero|queremos|quisiera|quisi[eé]ramos|quer[ií]a|quer[ií]amos|necesito))\\s+ver(?!\\p{L})${NOT_A_THING}`,
  '(?<!\\p{L})(?:(?:pasar|ir|pasamos|paso)\\s+a\\s+(?:verl[ao]|ver|conocer)|(?:voy|vamos)\\s+a\\s+(?:verl[ao]|conocer))(?!\\p{L})',
  '(?<!\\p{L})(?:me|nos)\\s+l[ao]\\s+(?:(?:pod[eé]s|puede[ns]?|podr[ií]as?|podr[ií]an)\\s+(?:mostrar|ense[nñ]ar)|mostr(?:[aá]s|ar[ií]as?|a)|muestra[ns]?|ense[nñ](?:[aá]s|a[ns]?|ar[ií]as?))(?!\\p{L})',
  '(?<!\\p{L})(?:mostr[aá]r|ense[nñ][aá]r)(?:me|nos)l[ao](?!\\p{L})',
  `(?<!\\p{L})(?:(?:me|nos)\\s+(?:mostr[aá]s|mostrar[ií]as?|muestra[ns]?|mostra|mostram|ense[nñ][aá]s|ense[nñ]a[ns]?)|(?:mostrar|ense[nñ]ar)(?:me|nos)?)\\s+(?:el|la|tu|su|o|a|seu|sua|est[ae]|es[ae]|ess[ea])\\s+(?:\\p{L}+\\s+)?(?:${HOME_ES}|${HOME_PT})(?!\\p{L})`,
  `(?<!\\p{L})conhecer\\s+(?:o|a|seu|sua|est[ea]|ess[ea])\\s+(?:\\p{L}+\\s+)?(?:${HOME_PT})(?!\\p{L})`,
  '(?<!\\p{L})en persona(?!\\p{L})',
  // "Ver la de Belgrano", "ver o que fica em Moema": a home by its place.
  '(?<!\\p{L})ver\\s+(?:(?:la|el|o|a)\\s+(?:de|del|d[ao]s?)|(?:la|el)\\s+que\\s+(?:est|qued|tien|publi)\\p{L}*|(?:o|a)\\s+que\\s+(?:fica|est[aá]|tem))(?!\\p{L})',
  `(?<!\\p{L})ver\\s+(?:o|a|seu|sua|est[ea]|ess[ea])\\s+(?:\\p{L}+\\s+)?(?:${HOME_PT})(?!\\p{L})`,
  `(?<!\\p{L})(?:d[aá]\\s+(?:pra|para)|(?:posso|podemos|poderia|poder[ií]amos|consigo))\\s+ver(?!\\p{L})${NOT_A_THING}`,
  '(?<!\\p{L})(?:(?:passar|ir)\\s+(?:a[ií]\\s+|l[aá]\\s+)?|(?:vou|vamos)\\s+(?:a[ií]|l[aá])\\s+)(?:para\\s+|pra\\s+)?(?:ver|conhecer)(?!\\p{L})',
  '(?<!\\p{L})(?:pode[m]?|poderia[m]?)\\s+(?:me|nos)\\s+mostrar(?!\\p{L})(?=\\s*(?:[?.!,]|$|o im|a casa|o ap))',
  '(?<!\\p{L})pessoalmente(?!\\p{L})',
  '(?<!\\p{L})(?:quero|queria|gostaria de|posso|podemos|quando posso|d[aá] (?:pra|para)|quiero|quisiera|queremos|puedo|podemos|me gustar[ií]a)\\s+(?:ir\\s+)?(?:a\\s+)?(?:conhecer|conocer)(?=\\s*$|\\s+(?:no|na|em|à|às|de manh[aã]|hoje|amanh[aã]|a las?|hoy|ma[nñ]ana|el|esta?e?)(?!\\p{L}))',
].map((re) => new RegExp(re, 'iu'));
/** What makes it a look from afar, or at something about the home, when it follows. */
const FROM_AFAR =
  /^\s*(?:listing|ads?|locations?|address|details?|prices?|kitchen|bathroom)(?!\p{L})|(?<!\p{L})(?:maps?|mapa|street view|online|virtual\p{L}*|internet|web|website|sitio web|links?|v[ií]deos?|360|floor plans?|plano|planta|fotos?|photos?|pictures?|pics|im[aá]gen\p{L}*|imagens?)(?!\p{L})/iu;
/** And when it comes right before: "el link para ver la casa". */
const AFAR_BEFORE =
  /(?<!\p{L})(?:links?|v[ií]deos?|fotos?|photos?|pictures?|web|website|site|mapa?|maps?|plano|planta|p[aá]gina)\s+(?:\p{L}+\s+)?(?:to|para|pra|donde|onde|where|de)\s+(?:\p{L}+\s+){0,2}$/iu;

/** "I see it's been on the market a while" states something. */
const STATES = /(?:^|\p{P}\s*|(?<!\p{L})(?:and|but|so|as|because|hi|hello|ok|okay|yes)\s+)(?:i|we)\s+(?:also\s+)?$/iu;

/** "Thanks, I'll take a look" says goodbye; "I'll come by" does not. */
const A_LOOK = /^(?:take|have|get|look|check)(?!\p{L})/iu;
const LATER = /(?:(?<!\p{L})(?:i|we)(?:['’]?ll| will)|(?<!\p{L})(?:let (?:me|us)|going to|gonna)|^will)\s+(?:\p{L}+\s+)?$/iu;

/** A virtual tour is watched from afar, so the word "tour" in it is no visit. */
const VIRTUAL_TOUR =
  /(?<!\p{L})(?:(?:virtual|online|3d|360|v[ií]deo)[\s-]*(?:walk-?throughs?|tours?|visits?)|(?:tour|recorrido|visita|passeio)s?\s+(?:virtual(?:es)?|virtuais|online|3d|360|(?:en|por|em)\s+v[ií]deo))(?!\p{L})/giu;

const clauses = (text: string): string[] =>
  text.split(/[.,;:!?¿¡\n]+/).map((part) => part.trim());

/** Sentence by sentence: "Vi el aviso, ¿se puede ver la casa?" asks for a visit. */
const asksToSee = (text: string): boolean =>
  clauses(text).some((part) =>
    TO_SEE.some((re) => {
      const m = re.exec(part);
      return (
        m != null &&
        !FROM_AFAR.test(part.slice(m.index + m[0].length)) &&
        !AFAR_BEFORE.test(part.slice(0, m.index)) &&
        !STATES.test(part.slice(0, m.index)) &&
        !(A_LOOK.test(m[0]) && LATER.test(part.slice(0, m.index)))
      );
    }),
  );

const PATTERNS = [
  /\bshowings\b/i,
  /\b(?:an?|any|another|private|first|second|your|my|our|for|of|book|schedule|request|arrange|have|get|want|need|quick) showing\b/i,
  // EN
  /\bviewing\b/i,
  /(?<!(?:^|\p{P}\s*|\b(?:and|but|so|as|because|hi|hello|ok|okay|yes)\s+)(?:i|we)\s+(?:also\s+)?)\bsee (the|this|it)\b(?!(?:\s+(?!and\b|or\b)[a-z]+)?\s+(?:details?|price|listing|ad|address|location|map|website|link|contract|floor plan)s?\b)/iu,
  /\bschedule\b.*\b(visit|viewing|tour)\b/i,
  /\btours?\b/i,
  /\bvisit(ing|ar|a)?\b/i,
  // ES
  /\bvisitar\b/i,
  /\bvisita\b/i,
  /\bconocer (el|la|lo)\b/i,
  /\b(visitar|conocer|recorrer)l[aeo]s?\b/i,
  /\b(verlo|verla|verlos|verlas)\b/i,
  /\bagendar\b/i,
  /\brecorr(er|ido|idos)\b/i,
  // PT
  /\bagendar (uma )?visita\b/i,
  /\bvisitar (o|a)\b/i,
  /\bconhecer (o|a) (im[oó]vel|apartamento)\b/i,
  /\b(visit[aá]|conhec[eê]|v[eê])-l[ao]s?\b/i,
];

const VISIT_VERB =
  /\b(visit(?:ing|ar|a)?|viewing|showings?|tours?|recorr(?:er|idos?)|agendar|conocer (el|la|lo)|ver el (depto|departamento|piso|inmueble)|verlo|verla|(?:visitar|conocer|recorrer)l[aeo]s?|(?:visit[aá]|conhec[eê]|v[eê])-l[ao]s?)\b/i;

export function detectViewingIntent(said: string): boolean {
  const text = said.replace(VIRTUAL_TOUR, 'video');
  if (asksToSee(text)) return true;
  // "can I see the photos?" matches the loose "see the" pattern. That is a
  // media ask, not a viewing, unless a real visit verb is also present.
  if (detectPhotoIntent(text) && !VISIT_VERB.test(text)) {
    return clauses(text).some((c) => !detectPhotoIntent(c) && PATTERNS.some((re) => re.test(c)));
  }
  return PATTERNS.some((re) => re.test(text));
}

export function hasRecentViewingIntent(
  history: Array<{ who: string; text: string }> | null | undefined,
): boolean {
  return (history ?? [])
    .filter((entry) => entry.who === 'buyer')
    .slice(-3)
    .some((entry) => detectViewingIntent(entry.text));
}

const ANSWERABLE_FACT_PATTERNS = [
  /\b(precio|valor|cu[aá]nto\s+(sale|cuesta|vale)|expensas|ambientes?|dormitorios?|habitaciones?|bañ?os?|metros?|m2|m²|amenities|amenidades|cochera)\b/i,
  /\b(price|how much|hoa|fees?|bedrooms?|beds?|bathrooms?|baths?|square feet|sq ft|sqft|amenities|parking)\b/i,
  /\b(pre[cç]o|valor|quanto custa|condom[ií]nio|quartos?|dormit[oó]rios?|banheiros?|metros?|m2|m²|amenidades|garagem|vaga)\b/i,
];

const COUNT = '(?:\\d{1,2}|one|two|three|four|un[ao]?|dos|tres|cuatro|um|uma|dois|duas|tr[eê]s|quatro)';
const BY_ITS_ROOMS = new RegExp(
  `(?<!\\p{L})(?:${HOME_ES}|${HOME_PT}|el|la|o|a)\\s+(?:de|con|com)\\s+${COUNT}\\s+(?:amb(?:ientes?)?|dormitorios?|habitaci[oó]n(?:es)?|rec[aá]maras?|cuartos?|ba[nñ]os?|quartos?|dormit[oó]rios?|banheiros?|su[ií]tes?|vagas?|cocheras?)(?!\\p{L})|(?<!\\p{L}|\\d)${COUNT}[\\s-]*(?:bed(?:room)?s?|br|bath(?:room)?s?)(?:[\\s,/-]*(?:and\\s+)?${COUNT}[\\s-]*(?:bath(?:room)?s?|ba))?\\s+(?:${HOME_EN}|one)(?!\\p{L})`,
  'giu',
);

const ASKS =
  /(?<!\p{L})(?:cu[aá]nt\p{L}*|cu[aá]l\p{L}*|qu[eé]|quant\p{L}*|qua(?:l|is)|how|what|which|precio|price|pre[cç]o|valor|sale|cuesta|vale|expensas|hoa|fees?|condom[ií]nio|tiene[ns]?|tem|has|have|does|is|are|es|son|é|s[aã]o|saber|know|hay|there)(?!\p{L})/iu;
/** "Visitar el 2 ambientes con cochera": what follows says which home, unless it asks. */
function withoutTheHomeToVisit(clause: string): string {
  const at = [VISIT_VERB, ...PATTERNS, ...TO_SEE].reduce((first, re) => {
    const m = re.exec(clause);
    return m && m.index < first ? m.index : first;
  }, clause.length);
  return ASKS.test(clause.slice(at)) ? clause : clause.slice(0, at);
}

export function hasAnswerableFactAsk(text: string): boolean {
  // "The 2 bedroom apartment" says which one it is, and asks nothing.
  const asked = clauses(text).map(withoutTheHomeToVisit).join('. ').replace(BY_ITS_ROOMS, ' ');
  return ANSWERABLE_FACT_PATTERNS.some((re) => re.test(asked));
}

export function hasViewingIntentWithAnswerableFactAsk(text: string): boolean {
  return detectViewingIntent(text) && hasAnswerableFactAsk(text);
}

/**
 * A request for photos or a video goes before one to visit. Only speaking of
 * them does not: "Great video! Can I visit?".
 */
export function asksForMediaFirst(text: string): boolean {
  return asksForMedia(text) || (detectPhotoIntent(text) && !detectViewingIntent(text));
}

/**
 * Viewing short-circuit must not swallow a photo / price / confidential /
 * human ask. A clean numbered slot pick is NOT deferred (no competing ask).
 */
export function shouldDeferViewingShortCircuit(text: string): boolean {
  return (
    asksForMediaFirst(text) ||
    detectConfidentialIntent(text) ||
    detectHumanIntent(text) ||
    hasAnswerableFactAsk(text)
  );
}
