/**
 * A buyer with a visit booked who calls it off, wants to move it, cannot come,
 * asks when it is or speaks of "the visit" at all. Only for a thread that has
 * such a visit: without one, "I can't make it on Friday" is about the times we
 * offered.
 */
const PATTERNS = [
  // EN
  /\b(?:cancel|call(?:ing)? off|reschedul|postpon)\w*/,
  /\b(?:move|change|push back|bring forward)\b.{0,25}\b(?:visit|viewing|tour|appointment)\b/,
  /\b(?:change|push back|bring forward)\b.{0,15}\b(?:time|date|day|hour)\b/,
  /\b(?:can['’]?t|cannot|can not|won['’]?t|unable to|not (?:be )?able to|not going to)\s+(?:be able to\s+)?(?:make|come|go|attend|be there|get there|visit)\b/,
  /\b(?:what time|when)\s+(?:is|was|were|are)\b.{0,20}\b(?:visit|viewing|tour|appointment)\b/,
  /\b(?:what time|when)\s+(?:(?:is|was) it\s*(?:[?.!]|$)|(?:are|were) we (?:meeting|seeing|visiting)\b)/,
  /\b(?:running|be|am|i['’]?m) (?:\w+ ){0,2}late\b/,
  /\b(?:(?:another|(?:a )?different|other) (?:time|date|day|hour|slot)s?|(?:\w*day|tomorrow|week|\d|am|pm) instead)\b/,
  /\b(?:move|change|push|shift|switch|make) (?:it|this|that) (?:to |for |until )?(?:(?:next|this) )?(?:\w*day|tomorrow|\d)/,
  /\b(?:come|be there|go|meet|do it|visit|arrive|get there) (?:an? (?:bit|little|hour) )?(?:later|earlier)\b/,
  // ES
  /(?<!\p{L})(?:cancel|anul|reprogram|reagend|posterg|pospon|aplaz)\p{L}*/u,
  /(?<!\p{L})(?:cambi|mov|pas)(?:ar|er|emos|amos|a|o)(?:la|lo)?(?!\p{L}).{0,25}(?<!\p{L})(?:visita|turno|cita|horario|hora|d[ií]a|fecha)(?!\p{L})/u,
  /(?<!\p{L})no\s+(?:(?:voy|vamos) a\s+)?(?:pued[oa]|podemos|podr[eé]|podremos|poder|llego|llegamos|voy|vamos)(?:\s+(?:a\s+)?(?:ir|asistir|llegar|visitar|estar))?(?=\s*(?:[.,!?]|$|a (?:la|esa) (?:visita|cita)|ma[nñ]ana|hoy|el |para la visita))/u,
  /(?<!\p{L})no\s+(?:(?:voy|vamos) a )?(?:pued[oa]|podemos|podr[eé]|poder)\s+(?:ir|asistir|llegar)(?!\p{L})/u,
  /(?<!\p{L})(?:a qu[eé] hora|cu[aá]ndo|qu[eé] d[ií]a)\s+(?:quedamos|(?:es|era|qued[oó]|tengo|tenemos|ten[ií]a)(?=\s*(?:[?.!]|$)|.{0,15}(?<!\p{L})(?:visita|cita|turno)))(?!\p{L})/u,
  /(?<!\p{L})lleg(?:o|a|amos|ar|ar[eé]|aremos|ando)(?: [\p{L}\d]+){0,3} tarde(?!\p{L})/u,
  /(?<!\p{L})(?:me|nos|estoy|estamos|voy|vamos|vou|estou) (?:\p{L}+ ){0,2}(?:atras|retras|demor)\p{L}*/u,
  // "Pasarla al viernes", "podemos cambiar para mañana", "mudar para sexta"
  /(?<!\p{L})(?:cambi|mov|mu[eé]v|pas|corr|adelant|mud|troc)\p{L}*(?: \p{L}+)?(?: (?:al|para|pra|a)(?: (?:el|la|a|o))?) (?:lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|ma[nñ]ana|hoy|pr[oó]xim[ao]|semana|segunda|ter[cç]a|quarta|quinta|sexta|amanh[aã]|hoje)(?!\p{L})/u,
  /(?<!\p{L})(?:cambi|mov|pas|corr|adelant)(?:ar|er|emos|amos)l[ao] (?:a|para) las? \d/u,
  /(?<!\p{L})(?:ir|llegar|vernos|verl[ao]|ser|chegar|visitar)(?: (?:un|um) (?:poco|pouco|rato))? (?:m[aá]s|mais) (?:tarde|temprano|cedo)(?!\p{L})/u,
  /(?<!\p{L})otr[ao]s? (?:horarios?|d[ií]as?|horas?|fechas?|turnos?)(?!\p{L})/u,
  /(?<!\p{L})en (?:vez|lugar) del? (?:las? |el )?(?:\d|lunes|martes|mi[eé]rcoles|jueves|viernes|s[aá]bado|domingo|ma[nñ]ana|hoy)/u,
  // PT
  /(?<!\p{L})outr[ao]s? (?:hor[aá]rios?|dias?|horas?|datas?)(?!\p{L})/u,
  /(?<!\p{L})(?:em vez|ao inv[eé]s|no lugar) d[aeo]s? (?:\d|segunda|ter[cç]a|quarta|quinta|sexta|s[aá]bado|domingo|amanh[aã]|hoje)/u,
  /(?<!\p{L})(?:remarc|desmarc|adi(?:ar|ando|e)(?!\p{L}))\p{L}*/u,
  /(?<!\p{L})(?:mud|troc|pass)ar(?!\p{L}).{0,25}(?<!\p{L})(?:visita|hor[aá]rio|hora|dia|data)(?!\p{L})/u,
  /(?<!\p{L})n[aã]o\s+(?:(?:vou|vamos)\s+)?(?:poss[oa]|podemos|poderei|poder|consigo|conseguir|conseguirei|vou|vamos)\s+(?:ir|comparecer|chegar|estar|visitar)(?!\p{L})/u,
  /(?<!\p{L})(?:que horas|quando|que dia)\s+(?:é|e|era|foi|ficou|seria|tenho)(?=\s*(?:[?.!]|$)|\s.{0,15}(?<!\p{L})visita)/u,
  /(?<!\p{L})(?:cheg|atras)\p{L}*(?: [\p{L}\d]+){0,3} (?:atrasad[oa]|tarde)(?!\p{L})/u,
];

/** "La visita", "our viewing": the one they have. "Una visita" is a new one. */
const THE_VISIT = [
  /(?<!\p{L})(?:la|mi|nuestra|esa|esta|dicha|para|tenemos|tengo|confirm\p{L}*)\s+(?:la\s+)?(?:visita|cita)(?!\p{L})/u,
  /(?<!\p{L})(?:a|da|na|à|minha|nossa|essa|esta|temos|tenho)\s+(?:a\s+)?visita(?!\p{L})/u,
  /(?<!\p{L})(?:el|mi|nuestro|ese|del|al)\s+turno(?!\p{L})/u,
  /\b(?:the|my|our|that|this|confirm\w*)\s+(?:visit|viewing|appointment)\b/,
  /\b(?:tomorrow|today|(?:mon|tues|wednes|thurs|fri|satur|sun)day)['’]s\s+(?:visit|viewing|appointment)\b/,
];
/** They ask for one more, or for another; "la visita agendada" is the one they have. */
const NEW_VISIT =
  /(?<!\p{L})(?:otr[ao]s?|outr[ao]s?|another|(?:una?|uma|segunda|nueva|nova) (?:visita|cita|turno)|(?:an?|second|new) (?:visit|viewing|tour|appointment)|(?:agend|coordin|reserv|program)(?!(?:ad[ao]s?|amos|aron|aste|ou|ei|[oó]|[eé]|as?|a[cç]i?[oóãa][no]?)(?!\p{L}))\p{L}*|marcar|(?<!we )(?:book|schedule|arrange|set up)|(?:quier[oa]|quisiera|puedo|podr[ií]a|me gustar[ií]a|quero|queria|posso|gostaria de|can (?:i|we)|(?:i|we)(?:['’]d like| want) to)\s+(?:hacer|fazer|visitar|visit|ver|see|have))(?!\p{L})/u;

export function detectVisitChange(text: string): boolean {
  const said = text.toLowerCase();
  return (
    PATTERNS.some((re) => re.test(said)) ||
    (THE_VISIT.some((re) => re.test(said)) && !NEW_VISIT.test(said))
  );
}

/**
 * Nothing but "Cancelar" or "Hola, cancelar por favor". That is a stop word, unless the
 * buyer has a visit: then it is most likely the visit they call off.
 */
export function isBareCancel(text: string): boolean {
  return /^\W*(?:(?:please|por favor|hola|buenas|buen d[ií]a|buenos d[ií]as|buenas (?:tardes|noches)|hi|hello|hey|oi|ol[aá]|bom dia|boa (?:tarde|noite)|ok|perd[oó]n|disculpas?|sorry|desculpas?|desculpe)[^\p{L}]+)*cancel(?:ar?|o|ad[ao]|l?ed|al[ao]|em|en)?(?:\W+(?:please|por favor|gracias|obrigad[oa]|thanks?(?: you)?))*\W*$/iu.test(
    text,
  );
}
