/**
 * Deterministic, $0 "the buyer wants to SEE the listing video / a tour" detector.
 * Promoted out of the demo (demo-strings.isVideoIntent) so the REAL concierge
 * policy can short-circuit a video-intent message to a `propose_video` decision
 * BEFORE the LLM. Conservative: a miss falls through to the normal answer path.
 * The `\bv[ií]deos?\b` word boundary keeps it from firing on unrelated words;
 * es/pt "vídeo" and "tour/recorrido/filmación/grabación/clip" cover the common
 * phrasings across all three locales.
 */
export function detectVideoIntent(text: string): boolean {
  const t = text.toLowerCase();
  return /\bv[ií]deos?\b|\btours?\b|\brecorrido|\bfilmaci[oó]n|\bgrabaci[oó]n|\bclipe?\b|\bv[ií]deozinho/.test(
    t,
  );
}

/** Buyer is asking for listing photos / pictures, not a viewing tour. */
export function detectPhotoIntent(text: string): boolean {
  return /\b(photos?|pictures?|pics?|images?|fotos?|im[aá]genes?|imagens?|kitchen|bathroom|balcony|living room|floor plan|planta)\b/i.test(
    text,
  );
}
