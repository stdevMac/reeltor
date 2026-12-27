function fold(s: string): string {
  return s
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function detectNegotiationIntent(text: string): boolean {
  const t = fold(text);
  return /(precio\s*(minimo|final|ultimo|reserva)|numero\s*final|\b(minimum\s+price|final\s+price|latest\s+price|reserve\s+price|descuento|rebaja|baja\s+(el\s+)?precio|contraoferta|oferta|pagar\s+(cash|en\s+efectivo)|aceptan?\s+\d|deix[ao]\s+por|desconto|menor\s+preco|menor\s+preço)\b)/u.test(
    t,
  );
}

export function detectDocumentIntent(text: string): boolean {
  // "planta baja/alta" is a floor ("¿es planta baja?"), not a floor plan.
  const t = fold(text);
  return /\b(floor\s+plan|planos?|planta(?!\s+(?:baja|alta)\b)|escritura|title\s+deed|bylaws?|reglamento|regulamento|documentos?)\b/u.test(
    t,
  );
}
