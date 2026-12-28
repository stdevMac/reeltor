const MEDIA =
  '(?:v[ií]deos?|v[ií]deozinho|clipe?|reel|photos?|pictures?|pics?|images?|fotos?|im[aá]gen(?:e?s)?|imagens?|floor plans?|plan[ao]s?|(?:virtual|online|3d|360) tours?|(?:tour|recorrido|visita)s? (?:virtual(?:es)?|virtuais|online|3d|360))';
/** "No vi el video" and "vi que hay un video" have not watched it. */
const NOT_YET = "(?<!(?:(?<!\\p{L})(?:no|n[ãa]o|not|never|nunca)|n['’]t)\\s+(?:\\p{L}+\\s+)?)";
/** "Vi el video y me encantó" has watched it, and "great photos!" has seen them. */
const SEEN = new RegExp(
  [
    `${NOT_YET}(?<!\\p{L})(?:vi|vimos|viendo|vendo|mir[eé]|miramos|mirando|saw|seen|seeing|watched|watching|looked at|looking at|loved|liked|i (?:really )?(?:like|love)|assisti|assistimos|olhei|olhando|gostei|gostamos|adorei|amei|despu[eé]s de ver|depois de ver|al ver|ao ver)\\s+(?:(?!(?:que|that|if|si|se)\\s)\\p{L}+\\s+){0,3}?${MEDIA}(?!\\p{L})`,
    `(?<!\\p{L})(?:me|nos)\\s+(?:gust|encant)(?:[oó]|aron|an?|aba)\\s+(?:\\p{L}+\\s+){0,3}?${MEDIA}(?!\\p{L})`,
  ].join('|'),
  'giu',
);
const REQUESTED = new RegExp(
  `(?<!\\p{L})(?:send|share|show|see|view|watch|have|has|got|get|any|more|other|want|need|like|please|there|with|mand\\p{L}*|pas[aá]\\p{L}*|env[ií]\\p{L}*|compart\\p{L}*|ten[eé]s|tienen?s?|tendr\\p{L}*|hay|ver|mostr\\p{L}*|muestr\\p{L}*|m[aá]s|otr[ao]s?|tem|t[eê]m|mais|outr[ao]s?|quiero|quero|quisiera|queria|necesito|preciso|algun[ao]?s?|alg[uú]n|algum\\p{L}*)\\s+(?:\\p{L}+\\s+){0,3}?${MEDIA}(?!\\p{L})|^\\P{L}*${MEDIA}\\P{L}*$`,
  'iu',
);
const HAVE_A_TOUR =
  /(?<!\p{L})(?:(?:you|they|listing|house|property) have|is there|hay|ten[eé]s|tienen?|tem|t[eê]m)\s+(?:(?:a|an|any|un|alg[uú]n|um|algum)\s+)?(?:tour|recorrido)(?=\s*(?:[?.!,]|$|of\b|del?\b|d[ao]\b))/u;
/** They ask to be sent or shown photos or a video, not only speak of them. */
export function asksForMedia(text: string): boolean {
  return REQUESTED.test(text.replace(SEEN, ' ')) || HAVE_A_TOUR.test(text.toLowerCase());
}

/**
 * Deterministic "the buyer wants to SEE the listing video" detector, checked
 * before the model. Conservative: a miss falls through to the normal answer
 * path. "A tour" is a visit unless they say it is a virtual one.
 */
export function detectVideoIntent(text: string): boolean {
  const t = text.toLowerCase().replace(SEEN, ' ');
  return (
    /\bv[ií]deos?\b|\bv[ií]deozinho|\bfilmaci[oó]n|\bgrabaci[oó]n|\bclipe?\b/.test(t) ||
    /\b(virtual|online|3d|360)\s+tour|\b(tour|recorrido|visita)s?\s+(virtua|online|3d|360)/.test(t) ||
    // "Do you have a tour?" asks for a recording. "Can I have a tour?" and "do
    // you have tours on Saturday?" ask for a visit.
    HAVE_A_TOUR.test(t)
  );
}

/** Buyer is asking for listing photos / pictures, not a viewing tour. */
export function detectPhotoIntent(text: string): boolean {
  // "Vi las fotos y me gustó" has them already.
  text = text.replace(SEEN, ' ');
  return /\b(photos?|pictures?|pics?|images?|fotos?|im[aá]genes?|imagens?|kitchen|bathroom|balcony|living room|floor plan|planta)\b/i.test(
    text,
  );
}
