/**
 * Text and logo preparation shared by every satori surface (overlay, brand
 * layer, closing card, poster, flyer).
 */
import sharp from 'sharp';

// Pictographs plus the pieces that glue them together: flags, skin tones,
// variation selector, zero-width joiner, keycap and tag characters.
const EMOJI =
  /\p{Extended_Pictographic}|\p{Regional_Indicator}|[\u{1F3FB}-\u{1F3FF}\u{E0020}-\u{E007F}\uFE0F\u200D\u20E3]/gu;

/**
 * Drop emoji: none of the bundled OFL fonts has the glyphs, so satori paints a
 * "NO GLYPH" box in the middle of the agent's artwork. Text symbols that the
 * fonts do carry (©, ®, ™) are Extended_Pictographic too and are kept.
 */
export function renderableText(text: string): string {
  return text
    .replace(EMOJI, (c) => (c === '©' || c === '®' || c === '™' ? c : ''))
    .replace(/[^\S\n]{2,}/g, ' ')
    .trim();
}

export interface FittedLogo {
  png: Buffer;
  width: number;
  height: number;
}

/**
 * Fit an uploaded logo inside a box. Bounding the width matters as much as the
 * height: a 4000x200 wordmark scaled by height alone is wider than the canvas.
 * Returns null for an unreadable upload, which must never fail a render.
 */
export async function fitLogo(
  logo: Buffer | undefined,
  box: { width: number; height: number },
): Promise<FittedLogo | null> {
  if (!logo) return null;
  try {
    const { data, info } = await sharp(logo)
      .resize({ ...box, withoutEnlargement: true, fit: 'inside' })
      .png()
      .toBuffer({ resolveWithObject: true });
    return { png: data, width: info.width, height: info.height };
  } catch {
    return null;
  }
}
