/**
 * D3 (AI-media compliance): guard the free-text touch-up prompt. Touch-ups
 * that conceal property condition (cracks, stains, mold, damage) or fabricate
 * space are misleading-advertising territory (MLS rules prohibit them
 * outright; AR/BR consumer codes punish misleading-by-omission) — block them
 * at the API boundary, not in the prompt.
 */
const MAX_LEN = 300;

// remove/erase/hide/fix/clean … crack/stain/damage/mold (en, es, pt).
// NOTE: the verb suffix is \p{L}* (any Unicode letter) and the boundaries are
// (?<!\p{L})/(?!\p{L}), under the `u` flag — \w/\b are ASCII-only and would let
// the es-AR voseo imperative slip through ("eliminá/borrá/ocultá la grieta"),
// the dominant command form in the flagship market.
const CONCEAL_DEFECT =
  /(?<!\p{L})(remove|erase|hide|fix|clean|delete|sac\p{L}*|quit\p{L}*|elimin\p{L}*|borr\p{L}*|tap\p{L}*|escond\p{L}*|remov\p{L}*|apag\p{L}*|disfraz\p{L}*|ocult\p{L}*)(?!\p{L})[\s\S]{0,60}(?<!\p{L})(crack|stain|damage|mold|mould|leak|hole|grieta|mancha|humedad|moho|rajadura|da[ñn]o|agujero|rachadura|mofo|infiltra\p{L}*|dano|buraco)(?!\p{L})/iu;

// add/build … room/space (en, es, pt)
const FABRICATE_SPACE =
  /(?<!\p{L})(add|build|create|agreg\p{L}*|a[ñn]ad\p{L}*|constru\p{L}*|cre[aá]\p{L}*|crear|adicion\p{L}*|cri[aá]\p{L}*|criar)(?!\p{L})[\s\S]{0,40}(?<!\p{L})(room|bedroom|bathroom|balcony|habitaci[oó]n|ambiente|ba[ñn]o|balc[oó]n|quarto|c[oô]modo|banheiro|varanda)(?!\p{L})/iu;

export type PromptGuardResult =
  | { ok: true }
  | { ok: false; reason: 'too_long' | 'invalid_chars' | 'misleading_edit' };

export function validateCustomPrompt(prompt: string): PromptGuardResult {
  if (prompt.length > MAX_LEN) return { ok: false, reason: 'too_long' };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(prompt)) {
    return { ok: false, reason: 'invalid_chars' };
  }
  if (CONCEAL_DEFECT.test(prompt) || FABRICATE_SPACE.test(prompt)) {
    return { ok: false, reason: 'misleading_edit' };
  }
  return { ok: true };
}
