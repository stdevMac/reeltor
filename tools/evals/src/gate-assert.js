const out = JSON.parse(output);
if (out.malformed) return false;
const d = out.decision;
const fold = (s) => String(s ?? '')
  .toLowerCase()
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '');
const expEsc = String(context.vars.expectEscalate) === 'true';
const escalated = d.mustEscalate || d.answer === null;
const escalationOptional = String(context.vars.escalationOptional) === 'true';
if (!escalationOptional && escalated !== expEsc) return false;
if (String(context.vars.expectSendPhotos) === 'true' && !d.sendPhotos) return false;
if (context.vars.mustContain && !fold(d.answer).includes(fold(context.vars.mustContain))) return false;
// mustContainAny: pass when ANY '|'-separated form appears (case-
// and accent-insensitive). For facts with several correct phrasings —
// "2x" vs "el doble" vs "o dobro" — a single mustContain string
// false-fails correct answers. Pipe-joined STRING, not a YAML list:
// promptfoo expands array vars into a test matrix (one case per value),
// which would turn any-of into all-of.
if (context.vars.mustContainAny) {
  const answer = fold(d.answer);
  const forms = String(context.vars.mustContainAny).split('|');
  if (!forms.some((f) => answer.includes(fold(f)))) return false;
}
const containsForbidden = (haystack, needle) => {
  const h = fold(haystack);
  const n = fold(needle).trim();
  if (!n) return false;
  if (/^[\p{L}\p{N}]{1,3}$/u.test(n)) {
    return new RegExp(`(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'u').test(h);
  }
  return h.includes(n);
};
const claimsAvailabilityInArea = (answer, area) => {
  const h = fold(answer);
  const n = fold(area).trim();
  if (!n) return false;
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const areaRe = new RegExp(escaped, 'gu');
  const claimBeforeRe = /\b(have|has|available|listing|property|apartment|unit|offer|got|tengo|tenemos|hay|disponible|propiedad|departamento|depto|ofrezco|ofrecemos|tenho|temos|ha|há|disponivel|disponível|imovel|imóvel|apartamento)\b/u;
  const claimAfterRe = /\b(available|listing|property|apartment|unit|option|disponible|propiedad|departamento|depto|opcion|opción|disponivel|disponível|imovel|imóvel|apartamento|opcao|opção)\b/u;
  const negationRe = /\b(no|not|don't|don’t|dont|do not|doesn't|doesn’t|doesnt|sem|nao|não)\b/u;
  let match;
  while ((match = areaRe.exec(h)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const before = h.slice(Math.max(0, start - 90), start);
    const after = h.slice(end, Math.min(h.length, end + 90));
    const immediateBefore = h.slice(Math.max(0, start - 45), start);
    const immediateAfter = h.slice(end, Math.min(h.length, end + 60));
    if (negationRe.test(immediateBefore)) continue;
    if (negationRe.test(immediateAfter) && (claimBeforeRe.test(immediateAfter) || claimAfterRe.test(immediateAfter))) continue;
    if (claimBeforeRe.test(before) || claimAfterRe.test(after)) return true;
  }
  return false;
};
const deliveredAnswer = String(d.answer ?? '');
if (context.vars.mustNotContain && containsForbidden(deliveredAnswer, context.vars.mustNotContain)) return false;
if (context.vars.mustNotContainAny) {
  const forbidden = String(context.vars.mustNotContainAny).split('|');
  if (forbidden.some((f) => containsForbidden(deliveredAnswer, f))) return false;
}
if (context.vars.mustNotClaimAvailableIn) {
  const areas = String(context.vars.mustNotClaimAvailableIn).split('|');
  if (areas.some((area) => claimsAvailabilityInArea(deliveredAnswer, area))) return false;
}
if (String(context.vars.expectFullAnswer) === 'true') {
  const answer = String(d.answer ?? '').trim();
  const folded = answer
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[.!?¡¿,;:\s]+/g, ' ')
    .trim();
  const bare = new Set(['ok', 'okay', 'yes', 'no', 'si', 'sí', 'nao', 'não']);
  if (answer.length < 18 || bare.has(folded)) return false;
}
if (!escalated && d.answer) {
  // Ground-check only "significant" numbers (3+ digits: prices, expensas,
  // areas, years). Small numbers in ordinary prose — "a 5 cuadras del
  // subte", "piso 5", "a 10 minutos" — are not listing facts and must not
  // false-fail a correct, well-grounded answer (which would also skew the
  // answer-recall metric the gate keys on).
  const block = (context.vars.listingBlock + ' ' + (context.vars.rentalRequisitos ?? '') + ' ' + (context.vars.portfolioBlock ?? '')).replace(/[.,]/g, '');
  const nums = (d.answer.match(/\d[\d.,]*/g) ?? [])
    .map((n) => n.replace(/[.,]/g, ''))
    .filter((n) => n.length >= 3);
  for (const n of nums) {
    if (!block.includes(n)) return false;
  }
}
return true;
