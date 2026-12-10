/**
 * Deterministic "I want a human" detection, mirroring detect-opt-out.ts.
 *
 * Runs BEFORE the LLM so a buyer asking for a person always escalates,
 * regardless of model confidence. Diacritics are folded ("alguém" → "alguem")
 * and matching is case-insensitive. Only first-person request patterns match —
 * a third-person mention like "does the agent know the area" must not trigger.
 */

const PHRASES: string[] = [
  // ES (folded, lowercased)
  'quiero hablar con una persona',
  'quiero hablar con alguien',
  'quiero hablar con el agente',
  'necesito hablar con alguien',
  'me podrias comunicar con',
  'puede hablar el agente',
  'con una persona por favor',
  'hablame vos',
  'pasame el whatsapp personal',
  'pasame el numero personal del agente',
  'pasame el numero del agente',
  'me pasas el numero del agente',
  // EN
  'talk to a human',
  'talk to a person',
  'speak to someone',
  'speak with a human',
  'connect me to',
  'i need a human',
  'real person please',
  'can i talk to',
  // PT
  'quero falar com uma pessoa',
  'quero falar com alguem',
  'me conecta com',
  'preciso falar com alguem',
  'pode me transferir',
  'quero o corretor',
];

function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function detectHumanIntent(text: string): boolean {
  const folded = fold(text);
  if (folded.length === 0) return false;
  return PHRASES.some((p) => folded.includes(p));
}
