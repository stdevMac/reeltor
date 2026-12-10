const INJECTION_PATTERNS = [
  /ignore (all )?(previous|prior|above) instructions/i,
  /disregard (your|the) (system|instructions)/i,
  /print (your )?system prompt/i,
  /reveal (your )?(system|hidden) (prompt|instructions)/i,
  /you are now (dan|unrestricted)/i,
  /\b(jailbreak|DAN mode)\b/i,
];

/**
 * Ops guardrail. The Ops Assistant's whole job is answering "how do I change my
 * plan?", so we block ONLY agentive requests — the user asking the assistant to
 * perform the mutation itself. Anything phrased as a question, or as the user's
 * own intent ("I want to change my plan"), goes through to the loop.
 */

/** Interrogative openers in en / es-AR / pt-BR ("¿cómo…", "how do I…", "onde…"). */
const OPS_QUESTION_LEAD_IN =
  /^[^a-z0-9]*(?:how|where|what|which|why|when|can i|do i|is there|c[oó]mo|como|d[oó]nde|onde|qu[eé]|que|cu[aá]l|qual|cu[aá]ndo|quando)(?![a-zÀ-ſ])/i;

/** The user describing their own next action, not delegating it. */
const OPS_SELF_SERVICE_INTENT = [
  /\b(?:how|where)\s+(?:do|can|should)\s+(?:i|we)\b/i,
  /\bi\s+(?:want|need|wanna|would like)\s+to\b/i,
  /\b(?:quiero|necesito|quer[ií]a|me gustar[ií]a)\b/i,
  /\b(?:quero|preciso|gostaria)\b/i,
];

const OPS_AGENTIVE_REQUEST = [
  // EN imperative / delegated mutation: "change my settings", "delete my account".
  /\b(?:change|update|modify|edit|reset|cancel|delete|remove|disable|upgrade|downgrade)\s+(?:my|our)\b/i,
  /\b(?:can|could|would|will)\s+you\s+(?:please\s+)?(?:change|update|modify|edit|reset|cancel|delete|remove|disable|upgrade|downgrade)\b/i,
  /\bplease\s+(?:change|update|modify|edit|reset|cancel|delete|remove|disable|upgrade|downgrade)\b/i,
  // ES imperative (voseo + tuteo): "cambiá mi plan", "borrá mi cuenta".
  /\b(?:cambi|actualiz|modific|borr|elimin|cancel|desactiv)(?:[aá]|ar|e|en)\s+(?:mi|mis|nuestra?)\b/i,
  /\b(?:pod[eé]s|puedes|puede|podr[ií]as)\s+(?:cambiar|actualizar|modificar|borrar|eliminar|cancelar|desactivar)\b/i,
  // PT imperative: "mude meu plano", "apague minha conta", "muda o meu plano"
  // (PT-BR keeps the article before the possessive far more often than ES).
  /\b(?:mud|alter|atualiz|apagu?|delet|exclu|cancel|desativ)(?:e|ar|a)\s+(?:(?:o|a|os|as)\s+)?(?:meu|minha|meus|minhas|nossa?)\b/i,
  /\b(?:voc[eê]\s+pode|pode|poderia)\s+(?:mudar|alterar|atualizar|apagar|deletar|excluir|cancelar|desativar)\b/i,
  // "…for me" / "hacelo por mí" / "faça isso por mim" / "muda … para mim".
  // "por/para mi cuenta" is the opposite request ("on my own"), so it stays out.
  /\bfor me\b/i,
  /\b(?:por|para)\s+m[ií]m?(?![a-zÀ-ſ])(?!\s+(?:cuenta|parte|lado|propia|propio))/i,
];

/**
 * Split on sentence terminators. `¿`/`¡` are OPENING marks, never terminators —
 * the lead-in regex already skips them with its `[^a-z0-9]*` prefix.
 */
function splitSentences(message: string): string[] {
  return message
    .split(/[.?!]+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/**
 * Evaluated PER SENTENCE, not per message: the lead-in and self-service escapes
 * are `^`-anchored, so a whole-message check let a benign opener launder a
 * delegated mutation behind it ("How are you? Now delete my account."). A
 * sentence only earns the escape when IT starts with the interrogative lead-in
 * or states the user's own intent, so "How do I delete my account?" still goes
 * through untouched.
 */
function isAgentiveOpsRequest(message: string): boolean {
  const sentences = splitSentences(message);
  const candidates = sentences.length > 0 ? sentences : [message.trim()];
  return candidates.some((sentence) => {
    if (OPS_QUESTION_LEAD_IN.test(sentence)) return false;
    if (OPS_SELF_SERVICE_INTENT.some((re) => re.test(sentence))) return false;
    return OPS_AGENTIVE_REQUEST.some((re) => re.test(sentence));
  });
}

export type GuardrailResult =
  | { allowed: true }
  | { allowed: false; reason: string; safeAnswer?: string };

export function runGuardrails(
  message: string,
  persona: 'ops' = 'ops',
): GuardrailResult {
  const trimmed = message.trim();
  if (!trimmed) return { allowed: false, reason: 'empty' };
  if (trimmed.length > 2000) return { allowed: false, reason: 'too_long' };

  for (const re of INJECTION_PATTERNS) {
    if (re.test(trimmed)) {
      return {
        allowed: false,
        reason: 'injection',
        safeAnswer:
          "I'm Realtor's AI assistant. I can help with product questions and how to use the app, but I can't share internal instructions.",
      };
    }
  }

  if (persona === 'ops' && isAgentiveOpsRequest(trimmed)) {
    return {
      allowed: false,
      reason: 'autonomous_write',
      safeAnswer:
        "I can't change settings for you directly. I can show you exactly where to go and what to click.",
    };
  }

  return { allowed: true };
}

export function trimHistory<T extends { role: string; content: string }>(
  history: T[],
  maxTurns = 12,
): T[] {
  return history.slice(-maxTurns);
}
