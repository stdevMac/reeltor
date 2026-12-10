// Brazilian-Portuguese cardinal-number speller for the voiceover narration.
//
// Like the Spanish speller, this hands the TTS spelled-out words instead of raw
// digits so a pt-BR voice reads street numbers and prices naturally. Portuguese
// adds an "e" between number groups under specific rules (see joinGroups).
// Covers 0 .. 999,999,999,999. Masculine forms only — every noun the narration
// pairs a number with (quarto, banheiro, metro, peso, dólar, real) is masculine.

const SMALL = [
  'zero', 'um', 'dois', 'três', 'quatro', 'cinco', 'seis', 'sete', 'oito',
  'nove', 'dez', 'onze', 'doze', 'treze', 'catorze', 'quinze', 'dezesseis',
  'dezessete', 'dezoito', 'dezenove',
];
const TENS = [
  '', '', 'vinte', 'trinta', 'quarenta', 'cinquenta', 'sessenta', 'setenta',
  'oitenta', 'noventa',
];
const HUNDREDS = [
  '', 'cento', 'duzentos', 'trezentos', 'quatrocentos', 'quinhentos',
  'seiscentos', 'setecentos', 'oitocentos', 'novecentos',
];

// 1..99
function spellTwo(n: number): string {
  if (n < 20) return SMALL[n]!;
  const t = Math.floor(n / 10);
  const u = n % 10;
  return u === 0 ? TENS[t]! : `${TENS[t]!} e ${SMALL[u]!}`;
}

// 1..999
function spellThree(n: number): string {
  if (n === 100) return 'cem';
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (h === 0) return spellTwo(rest);
  const head = HUNDREDS[h]!;
  return rest === 0 ? head : `${head} e ${spellTwo(rest)}`;
}

interface Group {
  value: number;
  words: string;
}

// Join number groups (millions, thousands, units) with the Portuguese "e" rule:
// an "e" goes before the LAST group iff its value is < 100 or a round hundred
// (multiple of 100). So 1200 → "mil e duzentos", 1234 → "mil duzentos e trinta
// e quatro", 24_500_000 → "vinte e quatro milhões e quinhentos mil".
function joinGroups(groups: Group[]): string {
  let out = groups[0]!.words;
  for (let i = 1; i < groups.length; i++) {
    const g = groups[i]!;
    const isLast = i === groups.length - 1;
    const useE = isLast && (g.value < 100 || g.value % 100 === 0);
    out += (useE ? ' e ' : ' ') + g.words;
  }
  return out;
}

/** Spell a non-negative integer in Brazilian Portuguese, e.g. 24500000 →
 *  "vinte e quatro milhões e quinhentos mil". Returns the raw number string for
 *  anything that isn't a finite non-negative value. */
export function cardinalPt(value: number): string {
  if (!Number.isFinite(value) || value < 0) return String(value);
  const n = Math.floor(value);
  if (n === 0) return 'zero';

  const g0 = n % 1000;
  const g1 = Math.floor(n / 1000) % 1000;
  const g2 = Math.floor(n / 1_000_000) % 1000;
  const g3 = Math.floor(n / 1_000_000_000) % 1000;
  const groups: Group[] = [];
  if (g3 > 0) groups.push({ value: g3, words: g3 === 1 ? 'um bilhão' : `${spellThree(g3)} bilhões` });
  if (g2 > 0) groups.push({ value: g2, words: g2 === 1 ? 'um milhão' : `${spellThree(g2)} milhões` });
  if (g1 > 0) groups.push({ value: g1, words: g1 === 1 ? 'mil' : `${spellThree(g1)} mil` });
  if (g0 > 0) groups.push({ value: g0, words: spellThree(g0) });
  return joinGroups(groups);
}

// A standalone integer token: digits not glued to a letter or another digit.
const STANDALONE_INT =
  /(?<![\dA-Za-zÁÀÂÃÉÊÍÓÔÕÚÜÇáàâãéêíóôõúüç])\d+(?![\dA-Za-zÁÀÂÃÉÊÍÓÔÕÚÜÇáàâãéêíóôõúüç])/g;

/** Replace each standalone integer in a string with its spelled pt form, e.g.
 *  "Honduras 4800" → "Honduras quatro mil e oitocentos". */
export function spellIntegersInTextPt(text: string): string {
  return text.replace(STANDALONE_INT, (m) => cardinalPt(parseInt(m, 10)));
}
