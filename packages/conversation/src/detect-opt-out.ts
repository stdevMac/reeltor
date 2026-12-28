/**
 * Opt-out / stop-word detection.
 *
 * PRODUCT.md compliance:
 *   "Honor stop words. The first message Realtor sends mentions how to opt
 *    out; opt-out is enforced instantly across the agent's workspace."
 *
 * An opt-out ends the thread for good, so both errors are expensive: a miss
 * keeps writing to someone who said stop, a false positive loses a client. Only
 * three shapes count; anything else is left to the model:
 *
 *   - commands:      the whole message is a stop word ("baja", "stop please").
 *                    Inside a sentence these words mean other things ("planta
 *                    baja", "can you stop by?", "cancelar la visita").
 *   - stop/never + a messaging verb or noun: "no me escriban más", "stop texting
 *                    me", "basta de mensajes". What follows decides: a time, a
 *                    condition, another channel or a search limit ("no me manden
 *                    más caras") keeps the conversation open.
 *   - unsubscribe:   "darme de baja", "take me off your list", as long as it is
 *                    not about something else ("dar de baja el contrato").
 *
 * Pass only the buyer's own words, never a transcript of a photo or a quote.
 * Diacritics are folded so "não" matches "nao"; matching is case-insensitive.
 */

import type { ChatLocale } from './detect-locale';

interface OptOutSpec {
  locale: ChatLocale;
  /** Whole messages, once courtesy words and punctuation are gone. */
  commands: string[];
  /** Commands that also count as one clause of a longer message. */
  clauses: string[];
  /** "Don't write to me": open when a time, reason or channel follows. */
  refusals: RegExp[];
  /** "Don't send me …": closed only when it is about messages in general. */
  sendRefusals: RegExp[];
  /** "Stop texting me": closed whatever time follows. */
  stops: RegExp[];
  /** "Stop sending me …": closed unless it narrows a property search. */
  sendStops: RegExp[];
  unsubscribes: RegExp[];
}

/** Words that say nothing about what the buyer wants. */
const COURTESY = new RegExp(
  '\\b(?:' +
    [
      'por favor|por favorcito|porfa|gracias|muchas gracias|hola|buenas|buen dia|ya|ahora',
      'please|pls|plz|thanks|thank you|hi|hello|hey|ok|okay|now',
      'obrigad[oa]|ola|oi|agora|ja',
    ].join('|') +
    ')\\b',
  'g',
);

/** Ends a phrase: nothing, punctuation, a courtesy or a new clause. */
const END =
  "(?= ?(?:$|[.,;:!?()\\-\"])| (?:por favor|porfa|gracias|muchas gracias|please|pls|thanks|thank you|obrigad[oa]|ya|now|ok|y|e|ni|nem|and|or|nor|but|pero|mas ja|porque|que ya|que ja|because|i already|i'm|i am|or|ou|o (?:los|las) \\w+|senao|sino|chicos|gente|guys|xfa|further|no (?:me|nos|quiero|estoy|soy|tengo|more|longer|thanks)|nao|not|soy|sou)\\b)";

const FOR_GOOD_WORDS = 'mas|mais|nunca mas|nunca mais|nunca|jamas|again|any ?more|ever again|ever';
const FOR_GOOD = new RegExp(`^(?: a)? ?(?:${FOR_GOOD_WORDS})\\b`);
const NEVER_AGAIN = /\b(?:ever again|never again|nunca mas|nunca mais|(?:ni|nem) nunca)\b/;

/** "No me escriban por acá": the refused channel is this very chat. */
const REFUSES_THIS_CHAT =
  /^(?: (?:mas|mais|any ?more|again))? (?:por|en|en el|al|a|pelo|no|neste|on|at|via|through) (?:este |esta |this |mi |my )?(?:whats ?app|wpp|wsp|aca|aqui|chat|medio|numero|number)\b/;

/** One channel is refused, not contact itself. */
const ANOTHER_CHANNEL =
  /^(?: (?:mas|mais|any ?more|again))? (?:por|by|on|via|al|pelo|no|through)(?: (?:el|the|o|my|mi))? (?:telefono|phone|llamadas?|ligac\w+|telefone|e-?mail|mail|correo|calls?|celular|work phone)\b(?! (?:or|nor|and|o|ni|y|ou|nem|e)\b)/;

const EVERY_CHANNEL = new RegExp(
  '^ (?:(?:by|por) (?:phone|text|email|telefono|telefone|mail) (?:or|nor|and|o|ni|y|ou|nem|e)|(?:with|con|com) (?:(?:any|more|your|tus|sus|mas|mais|suas) )*(?:mensaj|mensage|messages|texts|whats|spam|publicidad|propaganda|llamad))',
);

/** Which property, which language: how to write, not whether to. */
const TOPIC_OR_STYLE =
  /^(?: (?:mas|mais|any ?more|again))? (?:(?:por|sobre|about|for|regarding|de|pela|pelo) (?:est[aeo]|es[aeo]|la|el|las|los|this|that|the|usted|vos|senhora?|a|o|essa|esse|isso)\b(?! (?:numero|medio|chat|via|number|noche|manana|tarde|dia|momento|manha|noite|enquanto))|(?:en|in|em) (?:ingles|espanol|castellano|portugues|english|spanish|portuguese|mayusculas?)\b)/;

/** "Unless the price drops", with no pause: an offer to go on. */
const CONDITION =
  /^(?: [a-z0-9']+){0,4} (?:si|if|se|unless|salvo|a menos|a no ser|a nao ser|excepto|except|until (?:i|you|it|there|we)|hasta que|ate que|ate eu)\b/;

/** "For now", "see you": no moment we could safely write at. */
const OPEN_ENDED =
  /^,? (?:por ahora|por el momento|por enquanto|for now|hasta (?:luego|pronto|nunca|nuevo)|ate (?:logo|mais|nunca|segunda ordem)|until further|(?:despues de|depois de|after) (?:esto|hoy|isso|hoje|this|that|today))\b/;

/** A moment or place right after the verb: "not then", not "never". */
const NOT_THEN = new RegExp(
  '^,?(?: (?:right|at|on|in|this|the|so|too|por|a|al|en|el|la|los|las|de|este|esta|estas|tan|muy|as|ao|da|na|no|nas|nos|em|tao))* (?:' +
    [
      'today|tonight|now|tomorrow|work|home|nights?|mornings?|evenings?|weekends?|late|early|until|before|after|during|while|yet|(?:mon|tues|wednes|thurs|fri|satur|sun)days?',
      'hoy|ahora|manana|tardes?|temprano|noches?|madrugada|mediodia|horas?|finde|fin(?:es)? de semana|trabajo|oficina|todavia|hasta|antes|despues|durante|mientras|lunes|martes|miercoles|jueves|viernes|sabados?|domingos?',
      'hoje|agora|amanha|noite|manha|cedo|trabalho|escritorio|ainda|ate|depois|enquanto|segunda|terca|quarta|quinta|sexta',
    ].join('|') +
    ')\\b',
);
/** "No more than once a day", "no more on Sundays", "not again until June". */
const NOT_THAT_OFTEN =
  /^ (?:mas|mais) (?:de (?:una?|uma?|dos|dois|duas|tres|\d)|temprano|tarde|cedo)\b/;

/** The buyer asks to be reached, says messages are fine, or will write first. */
const INVITES = new RegExp(
  [
    '(?<!\\bno )\\b(?:escribi?me|escribeme|escribame|escribanme|llamame|llameme|llamenme|mandame|mandeme|mandenme|enviame|envieme|envienme|avisame|aviseme|avisenme|hablame|contactame)\\b',
    '(?<!\\b(?:no|ni|nao|nem|e|ou|y|o|mais|nunca|que|voces?|vcs?) )\\bme (?:ligue?m?|escrevam?|escreve|chamem?|chama|avisem?|avisa|mande mensagem|manda mensagem)\\b(?! (?:mais|nunca))',
    '\\b(?:escreva|escreve|me escreve) (?:aqui|por aqui)\\b',
    "(?<!\\b(?:don'?t|not|never|or|and|nor|to|you|still|ever|please no) )\\b(?:call|text|email|message|whatsapp|write(?: to)?) me\\b(?! (?:again|any ?more|ever))",
    '\\b(?:you )?(?:can|may) (?:call|text|email|message|write(?: to)?) me\\b(?! (?:again|any ?more|ever))',
    '\\b(?:prefiero|prefiro|prefer|mejor|melhor|solo|solamente|unicamente|so|somente|apenas|only|just)(?: (?:por|via|by|el|la|un|a|to|que me|me))* (?:whats ?app|mensajes?|mensagens?|mensagem|messages?|messaging|texts?|text|texto|chat\\w*|escrib\\w*|calls?|llam(?:ada|es|en)\\w*|aca|aqui)\\b',
    '\\b(?:whats ?app|texts?|messages?|chat|aca|aqui|here) (?:is|are|esta|es|e) (?:better|fine|ok|good|bien|mejor|melhor)\\b',
    "\\bi(?:'ll| will) (?:(?:contact|text|message|write(?: to)?|let|reach out to) you|call)\\b",
    // Tired of the bot, not of the agent.
    '\\b(?:hablar con|falar com|(?:talk|speak) (?:to|with)|pasame con|quiero(?: que me \\w+)?|quero|want) (?:un |una |uma |um |a |an |the |el |la |o |otra |outra |real |actual |mi |my )*(?:humano|persona|pessoa|human|person|agente|agent|alguien|alguem|someone|corretora?|asesora?)\\b',
    "(?<!\\b(?:no|nao|not) )\\b(?:(?:yo )?(?:les?|te) (?:aviso|escribo|llamo|contacto|hablo)|(?:eu )?(?:te|lhes?) (?:aviso|chamo|escrevo|ligo)|eu (?:aviso|chamo|escrevo|ligo|entro em contato))\\b(?! (?:que|mas|mais)\\b)",
  ].join('|'),
);

/** The buyer goes on to say what they are looking for. */
const KEEPS_SEARCHING =
  /(?<!\b(?:no|nao|not|longer|stopped) )\b(?:busco|estoy buscando|necesito|procuro|estou procurando|preciso de|looking for|i need|quiero (?:una?|ver|algo|casa|departamento|depto)|quero (?:uma?|ver|algo|casa|apartamento|\d))\b|\b(?:solo|solamente|unicamente|only|just|so|somente|apenas) (?!(?:que|quiero|quero|stop|leave|want)\b)[a-z0-9]/;

const THIS_ONE =
  '(?:est[ae]s?|es[ae]s?|ess[ae]s?|aquel\\w*|(?:la|el|a|o) (?:primer[ao]?|primeir[ao]|segund[ao]|que|de|do|da)|this(?! to\\b)|that(?! to\\b)|these|the (?:first|second|last|one)|one of)';
/**
 * The buyer picked a property or wants to see, book or buy one: "no more
 * options, I want this one" ends the search, not the conversation.
 */
const WANTS_ONE = new RegExp(
  "(?<!\\b(?:no|nao|not|nunca|never|don'?t|longer)(?: (?:me|nos|i))? )\\b(?:" +
    [
      `(?:quiero|queremos|quisiera|me gust\\w+|nos gust\\w+|me encant\\w+|me interesa|interesad[oa]s? en|eleg\\w+|escog\\w+|prefiero|me quedo con|me decidi por|nos decidimos por|(?:voy|vamos) (?:con|por)) (?:a )?${THIS_ONE}`,
      `(?:quero|queremos|gost\\w+|ador\\w+|amei|escolh\\w+|prefiro|me interessa|interessad[oa]s? (?:em|n)|interesse (?:em |n)|(?:fico|ficar|vamos|vou) com|me decidi por) ?(?:de |d)?${THIS_ONE}`,
      `(?:want|love|like|liked|choose|chose|picked|prefer|decided on|settled on|going with|interested in|i'll take|we'll take) ${THIS_ONE}`,
      "(?:quiero|queremos|quisiera|quisieramos|me gustaria|puedo|podemos|podria|para|quero|queria|gostaria de|posso|podemos|want to|like to|love to|can i|can we|could i|could we|ready to|let's|going to) (?:\\w+ ){0,2}(?:visit(?:ar(?:l[ao])?)?|ver(?:l[ao])?|see|view|tour|buy|comprar(?:l[ao])?|reservar(?:l[ao])?|senar(?:l[ao])?|ofertar|offer|book|reserve|schedule|(?:hacer|fazer|make|put in) (?:una|uma|an) (?:oferta|proposta|offer))",
      `(?:avancemos|avanzo|sigamos|sigo|cerr\\w+|firm\\w+|reserv\\w+|compr[oa]|compramos|alquil[oa]|tomo|tomamos|fecho|fechamos|fechar|alugo) (?:con |com )?${THIS_ONE}`,
      '(?:list[oa]s?|pront[oa]s?) para (?:firmar|reservar|senar|comprar|avanzar|ofertar|assinar|fechar)',
      '(?:est[ae]|es[ae]|ess[ae]|this|this one|that one) (?:es|e|is) (?:perfect\\w*|perfeit\\w*|ideal|the one|great|la que|el que|a que|o que)',
      '(?:cuando|quando|when) (?:\\w+ ){0,3}(?:ver(?:l[ao])?|veo|vemos|vejo|visit\\w*|see|view|tour)',
    ].join('|') +
    ')\\b',
);

/** They bought or rented elsewhere: praise for a listing changes nothing. */
const ALREADY_SETTLED =
  /\b(?:already (?:bought|rented|signed)|ya (?:compr|alquil)(?:e|amos)|ja (?:compr|alug)(?:ei|amos))\b/;

const MESSAGE_NOUN =
  '(?:mensaj\\w*|msjs?|msgs?|whats ?app\\w*|notificac\\w*|notifications?|publicidad\\w*|propagandas?|spam|promoc\\w*|mensage(?:m|ns)|contato|contacto|messages?|texts?|sms|llamad\\w*|ligac\\w*|calls?|ads?|marketing|communications?)';
/** "Properties" as such; naming a kind ("casas") is a search preference. */
const ANY_LISTING =
  '(?:info|informacion|informacao|informacoes|information|propiedades|imoveis|listings?|properties|opciones|opcoes|options|ofertas?|offers?|avisos?|anuncios?|updates?|novedades|nada|anything(?: else)?|cosas|coisas?|stuff|things)';
const FILLER =
  '(?:mas|mais|nunca|jamas|again|any|more|any ?more|nada de|todos?|todas?|all|the|these|those|this|that|your|los|las|tus|sus|esos|esas|estos|estas|os|as|essas?|esses?|tantos?|tantas?|tipo de|otro|other|to receive|to get|recibir|receber)';
/** What may follow without narrowing the refusal to some properties. */
const NOT_A_LIMIT =
  "(?: (?:mas|mais|nunca|jamas|again|any ?more|ever|to me|from you|suyos?|de ustedes|de voces|de este tipo|desse tipo|deste tipo|(?:de|sobre|about) (?:propiedades|imoveis|listings|properties)|(?:de|da|from) (?:esta |su |la |essa |sua |this |your )?(?:inmobiliaria|imobiliaria|agency|company|empresa)|like (?:this|these)|por aca|por aqui|por whats ?app|a este numero|al celular|to this (?:number|phone)|to my phone|(?:que )?(?:no|nao) pedi|i (?:didn'?t|never) ask(?:ed)?(?: for)?))*";

const SEND_OBJECT = new RegExp(
  `^(?: ${FILLER}\\b)*(?: (?:${MESSAGE_NOUN}|${ANY_LISTING})\\b)?${NOT_A_LIMIT}`,
);
const ABOUT_MESSAGES = new RegExp(`^(?: ${FILLER}\\b)* ${MESSAGE_NOUN}\\b`);
const AT_END = new RegExp(`^${END}`);

/** Photos and kinds of property: after "stop sending" they narrow the search. */
const SEARCH_NOUN =
  /\b(?:casas?|departamentos?|deptos?|apartamentos?|aptos?|terrenos?|monoambientes?|ph|houses?|homes?|apartments?|condos?|studios?|places|listings?|properties|options|propiedades|opciones|imoveis|opcoes|fotos?|videos?|audios?|photos?|pics?|pictures)\b/;

const REJECTS = /^(?:no|not|nao|ya|ja|don'?t|do not|i already|i'm not|leave|dej|par[ae])/;

/** Things one can also "dar de baja" or cancel around a home. */
const OTHER_ACCOUNT =
  /\b(?:contrat\w*|alquiler\w*|gas|luz|agua|seguro|internet|cable|expensas|cochera|garant\w*|obra social|trabajo|empleo|actual|atual|current|monotributo|servicios?(?! de mensaj)|gimnasio|visitas?|reservas?|cita|turno|aviso|publicacion|aluguel|viewings?|visits?|tours?|showings?|appointments?|lease|hoa|fees?|clause)\b/;

const EN_CONTACT =
  '(?:contact|message|text|write(?: to)?|bother|spam|harass|whatsapp|reach out to)';
const EN_CONTACTING =
  '(?:messaging|texting|contacting|writing|calling|spamming|bothering|harassing|emailing|whatsapping)';
/** Someone else is the subject: a complaint or a story, not a request. */
const EN_NO_SUBJECT =
  "(?<!\\b(?:they|he|she|we|who|people|agents?|neighbou?rs|(?<!told |asked )you|if you|that)(?: still| just| really| even)? )(?<!\\bi )";

const ES_CONTACT_SUBJUNCTIVE =
  '(?:contacte[sn]?|escriba[sn]?|llame[sn]?|moleste[sn]?|hable[sn]?|joda[sn]?|insista[sn]?|spamee[sn]?|rompa[sn]?|hinche[sn]?)';
const ES_CONTACT_STEM = '(?:contact|escrib|llam|molest|habl|insist|spam|jod|hinch|acos|hostig)';
const ES_CONTACT_INF =
  '(?:escribir|molestar|contactar|llamar|insistir|hablar|spamear|joder|hinchar|acosar|hostigar)';
const PT_CONTACT =
  '(?:contate|contacte|escreva|perturbe|incomode|importune)m?';
const PT_CONTACT_INF =
  '(?:escrever|contatar|contactar|chamar|ligar|perturbar|incomodar|insistir|encher|importunar|spam)';
/** Places and purposes: "un lugar donde no me molesten". */
const NOT_ABOUT_US =
  '(?<!\\b(?:donde|para que|porque|si|cuando|onde|para|se|quando|mientras|siempre que) )';

const g = (source: string) => new RegExp(source, 'g');

const SPECS: OptOutSpec[] = [
  {
    // Checked first: "baja" and "cancelar" tell the languages apart, "stop" does not.
    locale: 'es',
    commands: [
      'baja', 'de baja', 'la baja', 'dar de baja', 'quiero la baja', 'solicito la baja',
      'pido la baja', 'parar', 'pare', 'paren', 'basta', 'cortala', 'cortenla', 'borrame', 'borrenme', 'cancelar', 'cancelar todo',
      'no molestar', 'no molesten', 'no molesten mas', 'no moleste', 'no moleste mas',
      'no molestes', 'no molestes mas',
      'no contactar', 'no contactar mas', 'no escribir', 'no escribir mas', 'no llamar mas',
      'no quiero nada mas', 'no quiero saber nada mas', 'quiero dar de baja',
    ],
    clauses: ['borrame', 'borrenme', 'basta', 'no molestar', 'no molesten', 'no molesten mas'],
    refusals: [
      g(`${NOT_ABOUT_US}\\bno (?:me|nos) ${ES_CONTACT_SUBJUNCTIVE}\\b`),
      g(`${NOT_ABOUT_US}\\bno (?:me|nos) (?:vuelva[sn]? a|siga[sn]?|este[sn]?) ${ES_CONTACT_STEM}\\w*`),
      g(`\\bno (?:vuelva[sn]? a|siga[sn]?) ${ES_CONTACT_STEM}\\w*(?:me|nos)\\b`),
      g('\\bno se (?:vuelvan a )?comuni(?:quen|car) (?:mas )?conmigo\\b'),
      g(`\\bno (?:escriba[sn]?|llame[sn]?|contacte[sn]?) (?=mas\\b)`),
      g(`\\b(?:nunca mas|jamas) (?:me|nos) (?:vuelva[sn]? a )?${ES_CONTACT_STEM}(?:e[sn]?|a[sn]?|ir|ar)\\b`),
      g(`\\bno quiero que (?:me|nos) (?:(?:vuelva[sn]? a|siga[sn]?|este[sn]?) )?${ES_CONTACT_STEM}\\w*`),
    ],
    sendRefusals: [
      g(`${NOT_ABOUT_US}\\bno (?:(?:me|nos) )?(?:mande[sn]?|envie[sn]?)\\b`),
      g('\\bno (?:me|nos) (?:vuelva[sn]? a|siga[sn]?) (?:mand|envi)\\w*'),
      g('\\bfavor(?: de)?,? no (?:me )?(?:mandar|enviar)(?:me)?\\b'),
      g('\\bno quiero que (?:me|nos) (?:(?:vuelva[sn]? a|siga[sn]?) )?(?:mand|envi)\\w*'),
      g('\\bno (?:quiero|deseo|me interesa) (?:seguir )?recib\\w+'),
      g(`\\bno quiero(?= (?:mas )?(?:nada de )?${MESSAGE_NOUN})`),
    ],
    stops: [
      g(`(?<!\\bno (?:me |nos )?)\\b(?:dej[ae]n?(?:me|nos)?|dejar|par[ae]n?|parar|basta|cesen) (?:ya )?de (?:${ES_CONTACT_INF}(?:me|nos)\\b|${ES_CONTACT_INF}\\b(?= (?:${FOR_GOOD_WORDS}|hoy|ahora|por|de noche|a la noche|a las|los|tan)\\b|${END.slice(3)})`),
      g(`\\b(?:basta|cort(?:a|e|en)la|terminenla|terminala)(?: ya)? (?:de|con) (?:(?:los|las|tus|sus|tantos|tantas) )?${MESSAGE_NOUN}`),
      g(`\\bno mas ${MESSAGE_NOUN}`),
      g('(?<!\\bno (?:me )?)\\b(?:dejenme|dejame|dejeme|dejennos|me dejen|me dejas|me dejan|dejarme) (?:en paz|tranquil[oa])\\b'),
    ],
    sendStops: [
      g('(?<!\\bno (?:me |nos )?)\\b(?:dej[ae]n?(?:me|nos)?|par[ae]n?|basta) (?:ya )?de (?:mandar|enviar)(?:me|nos)?\\b'),
      g('(?<!\\bno (?:\\w+ ){0,2})\\b(?:dejar|parar) de (?:mandar|enviar|recibir)(?:me|nos)?\\b'),
    ],
    unsubscribes: [
      g('(?<!\\bno (?:quiero )?)\\b(?:darme|dame|denme|deme|me (?:doy|des?|das|den|(?:\\w+ )?dar)) de baja\\b'),
      g(`\\bme dan de baja${END}`),
      g('\\b(?:dar|den|de|da) de baja (?:mi|este|a mi) (?:numero|contacto|suscripcion|telefono|celular)\\b'),
      g('\\bdesuscri\\w+'),
      g('\\bno quiero (?:mas )?estar (?:mas )?en (?:esta|la|su|tu) lista\\b'),
      g('^(?:hola,? )?(?:quiero |quisiera |necesito )?(?:cancelar|anular) (?:la |mi )?suscripcion\\b'),
      g('\\b(?:sa(?:c|qu)|borr|elimin|quit)(?:a|e|en|ar)(?:me|nos) (?:ya )?de (?:(?:la|las|tu|su|sus|esta|este|el|los) )?(?:lista|base|grupo|registro|sistema|contactos)\\b'),
      g('\\bme (?:\\w+ )?(?:sa(?:c|qu)|borr|elimin|quit)(?:a|e|en|an|es|ar) de (?:(?:la|las|tu|su|sus|esta|este|el|los) )?(?:lista|base|grupo|registro|sistema|contactos)\\b'),
      g('\\b(?:borr|elimin|sa(?:c|qu))(?:a|e|en|ar) mis? (?:numero|contacto|telefono|celular|datos)\\b'),
    ],
  },
  {
    locale: 'pt',
    commands: [
      'sair', 'quero sair', 'parem', 'pare com isso', 'parem com isso', 'chega', 'nao quero mais', 'nao quero mais nada',
      'nao perturbe', 'nao incomodar', 'nao incomode', 'cancelar inscricao',
      // Spanish as well: the language of the chat decides.
      'cancelar', 'cancelar tudo', 'parar', 'pare',
    ],
    clauses: ['nao quero mais', 'nao perturbe'],
    refusals: [
      g(`${NOT_ABOUT_US}\\bnao (?:me|nos) ${PT_CONTACT}\\b`),
      g('\\bnao (?:me|nos) (?:chamem?|liguem?)(?= (?:mais|nunca)\\b)'),
      g('(?<![a-z0-9] )\\bnao (?:me|nos) (?:chama|liga|escreve|perturba|incomoda)(?= mais\\b)'),
      g('\\bnao (?:escrevam?|liguem?|chamem?|contatem?|(?:me )?procurem?)(?= mais\\b)'),
      g(`\\bnunca mais (?:me|nos) (?:${PT_CONTACT}|chamem?|liguem?)\\b`),
      g(`\\bnao quero (?:mais )?que (?:voces? )?(?:me|nos) (?:${PT_CONTACT}|chamem?|liguem?|procurem?)\\b`),
      g('\\bnao entrem? (?:mais )?em contato(?: comigo\\b)?'),
      g('\\bpara nao (?:me|nos) (?:escrever|contatar|perturbar)(?:em)?\\b'),
      g('\\bfavor,? nao (?:me )?(?:ligar|chamar|escrever|contatar)\\b'),
      g('\\bnao quero (?:mais )?ser (?:contatad|incomodad|perturbad)[oa]\\b'),
      g('\\bnao quero mais (?:conversar|falar)(?: com voces?\\b)?'),
    ],
    sendRefusals: [
      g('\\bnao (?:(?:me|nos) )?(?:mandem?|enviem?)\\b'),
      g('\\bpara nao (?:me|nos) (?:mandar|enviar)(?:em)?\\b'),
      g('(?<![a-z0-9] )\\bnao (?:me|nos) (?:manda|envia)(?= mais\\b)'),
      g('\\bfavor,? nao (?:me )?(?:mandar|enviar)\\b'),
      g('\\bnunca mais (?:me|nos) (?:mandem?|enviem?)\\b'),
      g('\\bnao quero (?:mais )?que (?:voces? )?(?:me|nos) (?:mandem?|enviem?)\\b'),
      g('\\bnao (?:quero|desejo) (?:mais )?receber\\b'),
      g(`\\bnao quero(?= (?:mais )?${MESSAGE_NOUN})`),
    ],
    stops: [
      g(`(?<!\\bnao (?:me )?)\\b(?:par(?:a|ar|e|em)|deix(?:a|ar|e|em)|chega|basta) de (?:(?:me|nos) ${PT_CONTACT_INF}\\b|${PT_CONTACT_INF}(?:-me|-nos)\\b|${PT_CONTACT_INF}\\b(?= (?:mais|hoje|agora|por|de noite|a noite|tao)\\b|${END.slice(3)})`),
      g(`\\b(?:(?:basta|chega) de|parem? com) (?:(?:tantas?|as|essas) )?${MESSAGE_NOUN}`),
      g(`\\b(?:nao mais|sem mais) ${MESSAGE_NOUN}`),
      g('(?<!\\bnao )\\bme (?:deixa|deixe|deixem) em paz\\b'),
    ],
    sendStops: [
      g('(?<!\\bnao (?:me )?)\\b(?:par(?:a|ar|e|em)|deix(?:a|ar|e|em)|chega|basta) de (?:(?:me|nos) )?(?:mandar|enviar|receber)(?:-me|-nos)?\\b'),
    ],
    unsubscribes: [
      g('\\bdescadastr(?:ar|e|em|a)\\b'),
      g('\\bcancelar (?:a |minha )?inscricao\\b'),
      g('\\bcancelar o recebimento\\b'),
      g('\\bsair d(?:a|essa|esta|e sua) lista\\b'),
      g('\\bme (?:remov|tir|exclu|retir)(?:a|e|am|em|ar|er|ir) (?:d[aeo]s?|dessa|desta|desse) (?:suas? )?(?:lista|base|grupo|cadastro|sistema|contatos)\\b'),
      g(`\\b(?:me remova|remova-me|me descadastre)${END}`),
      g('\\b(?:apagu?|exclu|delet|remov)(?:a|e|em|am) (?:o )?meu (?:numero|contato|telefone|cadastro)\\b'),
    ],
  },
  {
    locale: 'en',
    commands: [
      'stop', 'just stop', 'i said stop', 'stop it', 'stop all', 'stopall', 'stop this', 'stop everything',
      'enough', 'cancel', 'cancel all', 'quit', 'end', 'do not disturb', 'do not contact', 'opt me out',
    ],
    clauses: ['stop', 'just stop', 'do not contact'],
    refusals: [
      g(`${EN_NO_SUBJECT}\\b(?:don'?t|do not|never|not to)(?: ever| bother to| try to| you ever)? (?:(?:call|email|${EN_CONTACT})(?:,| or| and) )*(?:${EN_CONTACT}|${EN_CONTACT} (?:or|and) (?:call|email)) (?:me|us|this number)\\b`),
      // Plenty of buyers dislike calls and love chat, so these need "again".
      g(`${EN_NO_SUBJECT}\\b(?:don'?t|do not|never)(?: ever)? (?:call|email) (?:me|us)(?= (?:ever|again|any ?more)\\b)`),
      g(`\\bi (?:don'?t|do not) want (?:you|you guys|anyone|anybody) to (?:call|email|${EN_CONTACT}) (?:me|us)\\b`),
      g("\\bi (?:don'?t|do not) want to (?:be (?:contacted|messaged|texted|bothered)|hear from you)\\b"),
    ],
    sendRefusals: [
      g(`${EN_NO_SUBJECT}\\b(?:don'?t|do not|never|stop trying to) send(?: (?:me|us))?\\b`),
      g("\\bi (?:don'?t|do not|no longer) want to (?:receive|get)\\b"),
      g(`\\bi (?:don'?t|do not|no longer) want(?= (?:(?:any|more|these|your) )*${MESSAGE_NOUN})`),
      g(`\\bno more(?= ${MESSAGE_NOUN})`),
    ],
    stops: [
      // "Don't stop texting me" asks for the opposite, "I stop texting" is a story.
      g(`(?<!\\b(?:don'?t|do not|never|can'?t|won'?t|not|i|i'll|we|they|he|she)(?: ever)? )\\b(?:stop|quit|cease) ${EN_CONTACTING}(?! me (?:sir|ma'am|mr|mrs|miss|dude|bro|buddy|honey|babe|names)\\b)(?:(?: to)? (?:me|us|my (?:phone|cell|number|home|house|wife|husband|partner|family)|this (?:number|phone))\\b|(?= (?:${FOR_GOOD_WORDS})\\b)|${END}|(?= (?:at|this|on|so|right|until|today|tonight)\\b))`),
      g(`\\b(?:stop|enough)(?: with| of)?(?: all)?(?: the| these| this| your)? ${MESSAGE_NOUN}\\b`),
      g("(?:^|[.,;:!?] ?|\\b(?:please|just|and|now|so|guys) )leave (?:me|us) alone\\b"),
    ],
    sendStops: [
      g("(?<!\\b(?:don'?t|do not|never|not|i|they|he|she) )\\b(?:stop|quit) sending(?: (?:me|us))?\\b"),
    ],
    unsubscribes: [
      g("(?<!\\b(?:don'?t|do not|not|didn'?t|never)(?: want to)? )\\b(?:unsubscribe|opt[ -]?out)\\b"),
      g(`\\b(?:remove|take) (?:me|my (?:number|name|phone)) (?:off|from|out of) (?:(?:of )?(?:the|this|that|your|any|all) )*(?:\\w+ )?(?:lists?|database|group|contacts|system)\\b`),
      g(`\\b(?:remove me|take me off)${END}`),
      g('\\b(?:delete|lose|remove|erase) my (?:number|phone|contact|info|data|details)\\b(?! and (?:use|add|save))'),
    ],
  },
];

function fold(s: string): string {
  return (
    s
      // "Dejé de llamar" (I stopped) folds onto "deje de llamar" (stop calling).
      .replace(/dejé(?= de )/gi, 'habia dejado')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      // Phone keyboards type a curly apostrophe.
      .replace(/[‘’]/g, "'")
      .toLowerCase()
      .replace(/\s*\n\s*/g, '. ')
      .replace(/\s+/g, ' ')
      .trim()
  );
}

/** The bare command of a message or clause: no emoji, punctuation or courtesy. */
function bare(folded: string): string {
  return folded
    .replace(/-/g, ' ')
    .replace(/[^a-z0-9' ]/g, ' ')
    .replace(COURTESY, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    // "STOP STOP" is one command, only angrier.
    .replace(/\b(.+?)(?: \1\b)+/g, '$1');
}

function invites(before: string, rest: string): boolean {
  return INVITES.test(before) || INVITES.test(rest);
}

function keepsTalking(refusal: string, before: string, rest: string): boolean {
  const aboutCalls = /llam|call|lig/.test(refusal);
  if (!aboutCalls && REFUSES_THIS_CHAT.test(rest)) return false;
  if (invites(before, rest)) return true;
  if (OPEN_ENDED.test(rest)) return false;
  if (
    ANOTHER_CHANNEL.test(rest) ||
    TOPIC_OR_STYLE.test(rest) ||
    CONDITION.test(rest) ||
    NOT_THAT_OFTEN.test(rest) ||
    // A comma starts a new thought: "no me escriban más, hoy compré".
    (/^ [a-z]+ [a-z]/.test(rest) && FOR_GOOD.test(rest) && NOT_THEN.test(rest.replace(FOR_GOOD, '')))
  ) {
    return true;
  }
  if (FOR_GOOD.test(rest) || NEVER_AGAIN.test(rest) || EVERY_CHANNEL.test(rest)) return false;
  // Whatever else follows says who, when or what about.
  return !AT_END.test(rest);
}

/** Refused as a whole ("nada más", "more listings"), with nothing narrowing it. */
function isAnySending(rest: string): boolean {
  const object = SEND_OBJECT.exec(rest)?.[0] ?? '';
  return AT_END.test(rest.slice(object.length));
}

/** Listings or info are refused, and the message shows interest in a property. */
function choseOne(before: string, rest: string): boolean {
  if (ABOUT_MESSAGES.test(rest) || ALREADY_SETTLED.test(rest)) return false;
  return WANTS_ONE.test(before) || WANTS_ONE.test(rest);
}

function refusesSending(before: string, rest: string): boolean {
  if (choseOne(before, rest)) return false;
  if (NEVER_AGAIN.test(rest)) return true;
  if (invites(before, rest) || KEEPS_SEARCHING.test(rest)) return false;
  const object = SEND_OBJECT.exec(rest)?.[0] ?? '';
  return isAnySending(rest) || OPEN_ENDED.test(rest.slice(object.length));
}

function stopsSending(before: string, rest: string): boolean {
  if (choseOne(before, rest) || invites(before, rest) || KEEPS_SEARCHING.test(rest)) return false;
  if (isAnySending(rest)) return true;
  const object = SEND_OBJECT.exec(rest)?.[0] ?? '';
  const clause = rest.split(/[.,;:!?]/, 1)[0]!;
  return NOT_THEN.test(rest.slice(object.length)) || !SEARCH_NOUN.test(clause);
}

function matchesSpec(folded: string, spec: OptOutSpec): boolean {
  if (spec.commands.includes(bare(folded))) return true;
  // "Basta, no me interesa" and "Stop. I bought", not "basta, me convenciste".
  const clauses = folded.split(/([.,;:!?]+ ?)/);
  for (let i = 0; i < clauses.length; i += 2) {
    if (!spec.clauses.includes(bare(clauses[i]!))) continue;
    const next = clauses.slice(i + 2).find((clause) => bare(clause) !== '') ?? '';
    if (!/^[,:]/.test(clauses[i + 1] ?? '') || next === '' || REJECTS.test(next)) return true;
  }
  const some = (
    patterns: RegExp[],
    decides: (match: string, before: string, rest: string) => boolean,
  ) =>
    patterns.some((re) =>
      [...folded.matchAll(re)].some((m) =>
        decides(m[0], folded.slice(0, m.index), folded.slice(m.index + m[0].length)),
      ),
    );

  return (
    some(spec.refusals, (match, before, rest) => !keepsTalking(match, before, rest)) ||
    some(spec.sendRefusals, (_match, before, rest) => refusesSending(before, rest)) ||
    some(spec.stops, (_match, before, rest) => !invites(before, rest)) ||
    some(spec.sendStops, (_match, before, rest) => stopsSending(before, rest)) ||
    some(spec.unsubscribes, (_match, _before, rest) => !OTHER_ACCOUNT.test(rest))
  );
}

export function detectOptOut(text: string): boolean {
  return detectOptOutLocale(text) !== null;
}

/**
 * If the message is an opt-out, return the locale derived from the matched
 * wording (e.g. "BAJA" → 'es', "SAIR" → 'pt'). Returns null when no opt-out
 * is detected. Useful when the message itself is too short to feed the
 * generic locale detector.
 */
export function detectOptOutLocale(
  text: string,
  threadLocale?: ChatLocale | null,
): ChatLocale | null {
  const folded = fold(text);
  if (folded.length === 0) return null;
  const found = SPECS.filter((spec) => matchesSpec(folded, spec)).map((s) => s.locale);
  if (found.length === 0) return null;
  // "STOP" is said in every language.
  if (threadLocale && (found.includes(threadLocale) || found[0] === 'en')) return threadLocale;
  return found[0]!;
}
