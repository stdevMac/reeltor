const set = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

/** "me llamo ana": nothing but a name follows, however it is written. */
const STATED =
  /(?<![\p{L}\p{N}])(?:me llamo|mi nombre es|my name is|my name['’]s|meu nome [ée]|(?:eu )?me chamo)\s+/giu;
/** "soy Ana", but also "soy inversor": only a capital letter tells them apart. */
const CLAIMED =
  /(?<![\p{L}\p{N}'’])(?:soy|i['’]?m|i am|eu sou|sou)\s+(?:[oa]\s+(?=\p{Lu}))?/giu;

/** Words that follow those phrases, capitalized or not, and name nobody. */
const NOT_NAMES = set(`
  a al an as at by con de del do da dos el em en eu for from i in is la las lo los me mi mucho muito my
  meu minha no not nao não o of on os para por que se sin the to un una um uma yo your with y e and
  dr dra mr mrs ms sr sra señor señora senhor senhora don doña dona
  agente agent asesor asesora broker cliente client corredor corredora corretor corretora comprador
  compradora buyer dueño dueña dono owner propietario propietaria proprietario proprietaria
  proprietário proprietária estudiante estudante student extranjero extranjera foreigner estrangeiro
  estrangeira inmobiliaria imobiliaria imobiliária inquilino inquilina tenant inversor inversora
  inversionista investor investidor investidora realtor martillero abogado abogada advogado advogada
  lawyer medico médico médica doctor doctora engineer ingeniero ingeniera engenheiro engenheira
  jubilado jubilada aposentado aposentada soltero soltera casado casada solteiro solteira single
  married nuevo nueva new ready sorry sure interested interesado interesada interessado interessada
  looking moving calling asking happy ok okay yes si sí sim hola hi hello oi
  american argentine argentinian argentino argentina brazilian brasileño brasileña brasileiro
  brasileira uruguayan uruguayo uruguaya uruguaio uruguaia chilean chileno chilena peruvian peruano
  peruana paraguayan paraguayo paraguaya paraguaio paraguaia bolivian boliviano boliviana colombian
  colombiano colombiana venezuelan venezolano venezolana venezuelano venezuelana mexican mexicano
  mexicana spanish español española espanhol espanhola portuguese portugues portugués portuguesa
  português italian italiano italiana french frances francés francesa francês german aleman alemán
  alemana alemão alemã british english inglés inglesa inglês irish scottish canadian canadiense
  canadense australian russian ruso rusa russo russa ukrainian indian pakistani chinese chino china
  chinês japanese korean emirati arab egyptian lebanese turkish israeli dutch swiss swedish polish
  porteño porteña cordobés cordobesa carioca paulista european europeo europea europeu
  christian muslim jewish catholic
  january february march april may june july august september october november december
  mucho bastante tanto poderosamente alguien nadie irrelevante already still listed private above
  below here there please thanks thank gracias obrigado obrigada disponible disponível available
  monday tuesday wednesday thursday friday saturday sunday`);

/** What people go on with right after their name. */
const GOES_ON = set(`
  y e and de from do da mi my meu minha tel cel telefono teléfono telefone celular whatsapp wsp
  quiero quisiera quería queria quero gostaria me te i estoy estou tengo tenho busco`);

/** "me llamó Ana ayer", typed without its accent, is about somebody else. */
const HAPPENED = set('ayer anoche hoy hace recien recién temprano');

const WORD = /^\p{L}+(?:['’-]\p{L}+)*/u;
const MAX_WORDS = 4;

const isCapitalized = (word: string) => /^\p{Lu}/u.test(word);
/** All capitals say nothing about which word is a name. */
const isShouted = (word: string) => word.length > 1 && word === word.toUpperCase();

function nameAt(rest: string, stated: boolean): string | null {
  const first = WORD.exec(rest)?.[0];
  if (stated && first && (!isCapitalized(first) || isShouted(first))) {
    return lowercaseNameAt(rest);
  }
  const words: string[] = [];
  let left = rest;
  while (words.length < MAX_WORDS) {
    const word = WORD.exec(left)?.[0];
    if (!word) break;
    const lower = word.toLowerCase();
    if (NOT_NAMES.has(lower) || (words.length > 0 && GOES_ON.has(lower))) break;
    if (!isCapitalized(word) || isShouted(word)) break;
    // "Ana's husband" is somebody else.
    if (/['’]s$/i.test(word)) return null;
    words.push(word);
    left = left.slice(word.length);
    const space = /^[ \t]+/.exec(left)?.[0];
    if (!space) break;
    left = left.slice(space.length);
  }
  if (words.length === 0 || words.join('').length < 2) return null;
  const next = /^[\p{L}\p{N}/@&]+/u.exec(left)?.[0]?.toLowerCase();
  if (!next || /^\d/.test(next)) return words.join(' ');
  // "I'm Dubai based": the phrase goes elsewhere.
  if (stated ? HAPPENED.has(next) : !GOES_ON.has(next)) return null;
  return words.join(' ');
}

const capitalize = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/**
 * "me llamo ana": nothing marks where the name ends, so it is one word, and a
 * second only when the phrase stops there ("me llamo ana garcía, tel ...").
 */
function lowercaseNameAt(rest: string): string | null {
  const [, first = '', second = '', after = ''] =
    /^(\p{L}+(?:['’-]\p{L}+)*)(?:[ \t]+(\p{L}+(?:['’-]\p{L}+)*))?(.*)/su.exec(rest) ?? [];
  const isWord = (word: string) =>
    word.length > 1 && !NOT_NAMES.has(word.toLowerCase()) && !/['’]s$/i.test(word);
  // "me llamo la atención": a stop word later on says it is no introduction.
  if (!isWord(first) || HAPPENED.has(second.toLowerCase())) return null;
  const endsThere = /^\s*(?:$|[.,;!()\n+\d]|-\s)/u.test(after);
  return isWord(second) && !GOES_ON.has(second.toLowerCase()) && endsThere
    ? `${capitalize(first)} ${capitalize(second)}`
    : capitalize(first);
}

/**
 * The name a buyer gives when introducing themselves ("soy Ana", "my name is
 * Ana López"), read without a model. Unclear phrases give null: "Buyer" is
 * better than a wrong name.
 */
export function introducedName(text: string): string | null {
  for (const [pattern, stated] of [
    [STATED, true],
    [CLAIMED, false],
  ] as const) {
    for (const match of text.matchAll(pattern)) {
      if (/(?<!\p{L})(?:no|not|não|nao|si|if|se)\s+$/iu.test(text.slice(0, match.index))) continue;
      const name = nameAt(text.slice(match.index + match[0].length), stated);
      if (name) return name;
    }
  }
  return null;
}
