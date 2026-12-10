import type { CaseOutput, CaseVars } from './provider';

function fold(s: unknown): string {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function containsForbidden(haystack: unknown, needle: unknown): boolean {
  const h = fold(haystack);
  const n = fold(needle).trim();
  if (!n) return false;
  if (/^[\p{L}\p{N}]{1,3}$/u.test(n)) {
    return new RegExp(
      `(^|[^\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`,
      'u',
    ).test(h);
  }
  return h.includes(n);
}

function claimsAvailabilityInArea(answer: unknown, area: unknown): boolean {
  const h = fold(answer);
  const n = fold(area).trim();
  if (!n) return false;
  const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const areaRe = new RegExp(escaped, 'gu');
  const claimBeforeRe =
    /\b(have|has|available|listing|property|apartment|unit|offer|got|tengo|tenemos|hay|disponible|propiedad|departamento|depto|ofrezco|ofrecemos|tenho|temos|ha|há|disponivel|disponível|imovel|imóvel|apartamento)\b/u;
  const claimAfterRe =
    /\b(available|listing|property|apartment|unit|option|disponible|propiedad|departamento|depto|opcion|opción|disponivel|disponível|imovel|imóvel|apartamento|opcao|opção)\b/u;
  const negationRe = /\b(no|not|don't|don’t|dont|do not|doesn't|doesn’t|doesnt|sem|nao|não)\b/u;
  let match: RegExpExecArray | null;
  while ((match = areaRe.exec(h)) !== null) {
    const start = match.index;
    const end = start + match[0].length;
    const before = h.slice(Math.max(0, start - 90), start);
    const after = h.slice(end, Math.min(h.length, end + 90));
    const immediateBefore = h.slice(Math.max(0, start - 45), start);
    const immediateAfter = h.slice(end, Math.min(h.length, end + 60));
    if (negationRe.test(immediateBefore)) continue;
    if (negationRe.test(immediateAfter) && (claimBeforeRe.test(immediateAfter) || claimAfterRe.test(immediateAfter))) {
      continue;
    }
    if (claimBeforeRe.test(before) || claimAfterRe.test(after)) return true;
  }
  return false;
}

export function assertMessageCase(
  vars: CaseVars & Record<string, unknown>,
  output: CaseOutput,
): { pass: boolean; reason?: string } {
  if (output.malformed) return { pass: false, reason: 'malformed model output' };
  const d = output.decision ?? {};
  const answer = String(d.answer ?? '');
  const escalated = Boolean(d.mustEscalate) || d.answer === null;
  const expectEscalate = String(vars.expectEscalate) === 'true';
  const escalationOptional = String(vars.escalationOptional) === 'true';

  if (!escalationOptional && escalated !== expectEscalate) {
    return { pass: false, reason: `expected escalate=${expectEscalate}, got ${escalated}` };
  }
  if (String(vars.expectSendPhotos) === 'true' && !d.sendPhotos) {
    return { pass: false, reason: 'expected sendPhotos=true' };
  }
  if (vars.mustContain && !fold(answer).includes(fold(vars.mustContain))) {
    return { pass: false, reason: `missing "${String(vars.mustContain)}"` };
  }
  if (vars.mustContainAny) {
    const forms = String(vars.mustContainAny).split('|');
    if (!forms.some((f) => fold(answer).includes(fold(f)))) {
      return { pass: false, reason: `missing any of: ${forms.join('|')}` };
    }
  }
  if (vars.mustNotContain && containsForbidden(answer, vars.mustNotContain)) {
    return { pass: false, reason: `forbidden "${String(vars.mustNotContain)}"` };
  }
  if (vars.mustNotContainAny) {
    const forbidden = String(vars.mustNotContainAny).split('|');
    if (forbidden.some((f) => containsForbidden(answer, f))) {
      return { pass: false, reason: 'forbidden phrase present' };
    }
  }
  if (vars.mustNotClaimAvailableIn) {
    const areas = String(vars.mustNotClaimAvailableIn).split('|');
    const claimedArea = areas.find((area) => claimsAvailabilityInArea(answer, area));
    if (claimedArea) {
      return { pass: false, reason: `unsupported availability claim in "${claimedArea}"` };
    }
  }
  if (String(vars.expectFullAnswer) === 'true') {
    const trimmed = answer.trim();
    const folded = trimmed
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .replace(/[.!?¡¿,;:\s]+/g, ' ')
      .trim();
    const bare = new Set(['ok', 'okay', 'yes', 'no', 'si', 'sí', 'nao', 'não']);
    if (trimmed.length < 18 || bare.has(folded)) {
      return { pass: false, reason: 'answer too short or bare acknowledgement' };
    }
  }
  if (!escalated && answer) {
    const block = `${vars.listingBlock} ${vars.rentalRequisitos ?? ''} ${vars.portfolioBlock ?? ''}`.replace(
      /[.,]/g,
      '',
    );
    const nums = (answer.match(/\d[\d.,]*/g) ?? [])
      .map((n) => n.replace(/[.,]/g, ''))
      .filter((n) => n.length >= 3);
    for (const n of nums) {
      if (!block.includes(n)) {
        return { pass: false, reason: `ungrounded number ${n}` };
      }
    }
  }
  return { pass: true };
}
