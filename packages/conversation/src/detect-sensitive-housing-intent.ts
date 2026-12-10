function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function detectSensitiveHousingIntent(text: string): boolean {
  const t = fold(text);
  if (!t.trim()) return false;
  const protectedClass =
    /\b(famil(y|ies)|children|kids|adults?\s+only|solo\s+adultos?|so\s+adultos?|s[oó]\s+adultos?|familias?|criancas?|crianças?|ninos?|niños?|chicos?|menores|religion|religiao|religión|race|raza|raca|raça|nationality|nacionalidad|nacionalidade)\b/u;
  const housingPolicy =
    /\b(allow|allowed|accept|accepted|ok(?:ay)?\s+with|only|permit|permitted|apto|acepta[sn]?|aceitam?|permite[mn]?|permiten|dejan|deixa[rm]?|restriccion(?:es)?|restricoes?|restrições?|building|predio|prédio|edificio)\b/u;
  return protectedClass.test(t) && housingPolicy.test(t);
}
