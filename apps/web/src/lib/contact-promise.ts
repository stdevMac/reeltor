const PROMISES = [
  // "Ana will get back to you", "I'll have the agent reach out"
  /\b(?:will|['’]ll|going to|have (?:the agent|them|him|her|\p{Lu}\p{L}+))\s+(?:(?!(?:an?|the)\s)\p{L}+\s+){0,3}?(?:contact|call|text|message|email|write(?: to)?|reach out|get back|get in touch|be in touch|follow up|let you know|answer personally)\b/iu,
  // "te va a responder", "se va a contactar", "te contacta en breve"
  /(?<!\p{L})(?:te|le|se)\s+(?:(?:va|van|voy)\s+a\s+)?(?:contact|comunic|llam|escrib|respond|avis)(?:ar|er|ir|a|an|e|en|ará|arán|erá|erán|irá|irán|o)(?!\p{L})(?!\s+(?:la atención|a (?:la|el)|al))/iu,
  /(?<!\p{L})(?:para que|a)\s+(?:te|le)\s+(?:contact|llam|escrib|respond)(?:e|en|a|an)(?!\p{L})/iu,
  // "em breve entra em contato", "o corretor responde em breve", "vai te ligar"
  /(?<!\p{L})(?:entr(?:ar|a|ará|am)\s+em\s+contato|(?:vai|irá)\s+(?:te\s+)?(?:contatar|ligar|chamar|responder|retornar|escrever)|(?:responde|retorna|liga)\s+(?:pessoalmente|em breve))(?!\p{L})/iu,
];

/**
 * Whether a reply tells the buyer that the agent will write or call. Without a
 * way to reach the buyer that is a promise nobody can keep.
 */
export function promisesContact(reply: string): boolean {
  return PROMISES.some((re) => re.test(reply));
}
