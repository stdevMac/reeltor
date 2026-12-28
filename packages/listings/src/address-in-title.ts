const set = (list: string) => new Set(list.split(/\s+/).filter(Boolean));

const STREET_TYPES = set(`
  st street ave avenue av avenida rd road blvd boulevard bulevar dr drive ln lane
  ct court pl place way hwy highway sq square ter terrace calle c cl carrer rua r al
  alameda travessa tv praca pasaje pje paseo ruta rodovia estrada carretera camino
  diagonal plaza plz`);
const UNIT_TYPES = set(`
  apt apartment apto apartamento depto dpto departamento dto unit suite ste piso
  flat floor fl ph planta puerta sala bloco block torre tower edificio building bldg
  office oficina local lote`);
const FILLER = set(`
  de del la las los el da do das dos the of and y e en em in a o
  n nº no nro num numero number s w ne nw se sw so`);

function tokens(text: string): string[] {
  return (
    text
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/(\d)[.,](?=\d{3}(?!\d))/g, '$1')
      .match(/[\p{L}\p{N}]+/gu) ?? []
  ).map((token) =>
    // "nº1500", "No.222"
    token.replace(/^(?:n[ºo]?|nro|num)(?=\d)/, ''),
  );
}

const isOrdinal = (token: string) => /^\d+(?:st|nd|rd|th)$/.test(token);
/** "1500b" and "1500" are the same door. */
const numberOf = (token: string) => /^\d+/.exec(token)?.[0].replace(/^0+(?=\d)/, '');

/**
 * The part of an address that says which door: up to the first piece with both
 * a street and a number. Zip codes and cities come after it.
 */
function streetTokens(address: string): string[] {
  const out: string[] = [];
  for (const piece of address.split(/[,\n;]/)) {
    const words = tokens(piece);
    out.push(...words);
    if (!UNIT_TYPES.has(words[0] ?? '') && out.some(numberOf) && out.some((w) => !numberOf(w))) break;
  }
  return out;
}

/** Words that tell this street from others; every word when none does. */
function streetWords(street: string[]): string[] {
  const names = street.filter(
    (w) =>
      w.length > 1 &&
      !numberOf(w) &&
      !FILLER.has(w) &&
      !STREET_TYPES.has(w) &&
      !UNIT_TYPES.has(w),
  );
  return names.length > 0 ? names : street.filter((w) => !FILLER.has(w));
}

/**
 * The numbers of `address` that `title` gives away: those it holds together
 * with any word of the street. Order and what is written in between ("123 N Main
 * St", "Rua Augusta, nº 1500") do not matter.
 */
export function doorNumbersInTitle(title: string, address: string): string[] {
  const inTitle = tokens(title);
  const titleNumbers = new Set(inTitle.map(numberOf).filter(Boolean));
  const street = streetTokens(address);
  const words = streetWords(street);
  return [...new Set(street.filter((w) => !isOrdinal(w)).map(numberOf))].filter(
    (n): n is string =>
      !!n &&
      titleNumbers.has(n) &&
      // The street may itself be a number: "Calle 50 1234", "5th Ave 350".
      words.some((w) => numberOf(w) !== n && inTitle.includes(w)),
  );
}

/** Whether `title` names the street of `address`, with or without the number. */
export function namesStreet(title: string, address: string): boolean {
  const inTitle = new Set(tokens(title));
  const words = streetWords(streetTokens(address));
  const ownName = words.some((w) => !numberOf(w) && !STREET_TYPES.has(w) && !UNIT_TYPES.has(w));
  return ownName
    ? words.some((w) => inTitle.has(w))
    : // "Calle 50": only the pair says which street.
      words.length > 0 && words.filter((w) => inTitle.has(w)).length > 1;
}
