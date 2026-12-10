// Spanish cardinal-number speller for the voiceover narration.
//
// The TTS mispronounces raw digits when reading Spanish: a street number like
// "4800" comes out garbled, and "1 baño" is read "uno baño" instead of the
// apocopated "un baño". So we hand the engine fully spelled-out words instead
// of digits. Argentina-first; covers 0 .. 999,999,999,999.

const SMALL = [
  'cero', 'uno', 'dos', 'tres', 'cuatro', 'cinco', 'seis', 'siete', 'ocho',
  'nueve', 'diez', 'once', 'doce', 'trece', 'catorce', 'quince', 'dieciséis',
  'diecisiete', 'dieciocho', 'diecinueve', 'veinte', 'veintiuno', 'veintidós',
  'veintitrés', 'veinticuatro', 'veinticinco', 'veintiséis', 'veintisiete',
  'veintiocho', 'veintinueve',
];
const TENS = [
  '', '', '', 'treinta', 'cuarenta', 'cincuenta', 'sesenta', 'setenta',
  'ochenta', 'noventa',
];
const HUNDREDS = [
  '', 'ciento', 'doscientos', 'trescientos', 'cuatrocientos', 'quinientos',
  'seiscientos', 'setecientos', 'ochocientos', 'novecientos',
];

export interface SpellOpts {
  /**
   * Apocopate a trailing "uno"/"veintiuno" to "un"/"veintiún" — used before a
   * masculine noun ("un baño", "veintiún metros") and before "mil"/"millón"
   * ("veintiún mil"). Left off for a standalone reading (a street number ending
   * in 1 is spoken "uno").
   */
  apocope?: boolean;
}

function apocopate(word: string): string {
  if (word === 'uno') return 'un';
  if (word === 'veintiuno') return 'veintiún';
  return word;
}

// 0..29 — index is range-guaranteed by every caller, hence the assertions.
function spellSmall(n: number, opts?: SpellOpts): string {
  const w = SMALL[n]!;
  return opts?.apocope ? apocopate(w) : w;
}

// 1..99
function spellTwo(n: number, opts?: SpellOpts): string {
  if (n < 30) return spellSmall(n, opts);
  const t = Math.floor(n / 10);
  const u = n % 10;
  if (u === 0) return TENS[t]!;
  return `${TENS[t]!} y ${spellSmall(u, opts)}`;
}

// 1..999
function spellThree(n: number, opts?: SpellOpts): string {
  if (n === 100) return 'cien';
  const h = Math.floor(n / 100);
  const rest = n % 100;
  if (h === 0) return spellTwo(rest, opts);
  const head = HUNDREDS[h]!;
  return rest === 0 ? head : `${head} ${spellTwo(rest, opts)}`;
}

/** Spell a non-negative integer in Spanish, e.g. 24500000 → "veinticuatro
 *  millones quinientos mil". Returns the raw number string for anything that
 *  isn't a finite non-negative value (defensive — callers pass clean ints). */
export function cardinalEs(value: number, opts?: SpellOpts): string {
  if (!Number.isFinite(value) || value < 0) return String(value);
  const n = Math.floor(value);
  if (n === 0) return 'cero';

  const millones = Math.floor(n / 1_000_000);
  const miles = Math.floor((n % 1_000_000) / 1000);
  const resto = n % 1000;
  const parts: string[] = [];

  if (millones > 0) {
    parts.push(
      millones === 1
        ? 'un millón'
        : `${cardinalEs(millones, { apocope: true })} millones`,
    );
  }
  if (miles > 0) {
    parts.push(miles === 1 ? 'mil' : `${spellThree(miles, { apocope: true })} mil`);
  }
  if (resto > 0) {
    parts.push(spellThree(resto, opts));
  }
  return parts.join(' ');
}

// A standalone integer token: a run of digits not glued to a letter or another
// digit, so unit/floor codes like "2A" or "A1" are left untouched.
const STANDALONE_INT =
  /(?<![\dA-Za-zÁÉÍÓÚÜÑáéíóúüñ])\d+(?![\dA-Za-zÁÉÍÓÚÜÑáéíóúüñ])/g;

/**
 * Replace each standalone integer in a string with its spelled Spanish form,
 * e.g. "Honduras 4800" → "Honduras cuatro mil ochocientos". Used for the
 * address line, which the TTS otherwise garbles.
 */
export function spellIntegersInText(text: string): string {
  return text.replace(STANDALONE_INT, (m) => cardinalEs(parseInt(m, 10)));
}
