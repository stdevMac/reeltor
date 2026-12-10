// Track 6 — shared constants for the voice-sample upload + process routes.

export const MAX_VOICE_SAMPLE_BYTES = 10 * 1024 * 1024; // 10 MB

export const ALLOWED_VOICE_SAMPLE_CONTENT_TYPES = new Set<string>([
  'audio/mpeg',
  'audio/mp3',
  'audio/mp4',
  'audio/m4a',
  'audio/x-m4a',
  'audio/wav',
  'audio/wave',
  'audio/x-wav',
]);

export const ALLOWED_VOICE_SAMPLE_EXTENSIONS = ['.m4a', '.mp3', '.wav'] as const;

export const VOICE_SAMPLE_MAX_SUMMARY_WORDS = 120;

export function hasAllowedVoiceSampleExtension(filename: string): boolean {
  const lower = filename.toLowerCase();
  return ALLOWED_VOICE_SAMPLE_EXTENSIONS.some((ext) => lower.endsWith(ext));
}

export function clampWords(text: string, maxWords: number): string {
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length <= maxWords) return words.join(' ');
  return `${words.slice(0, maxWords).join(' ')}…`;
}
