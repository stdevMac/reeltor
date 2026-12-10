import { describe, expect, it } from 'vitest';
import {
  ALLOWED_VOICE_SAMPLE_CONTENT_TYPES,
  ALLOWED_VOICE_SAMPLE_EXTENSIONS,
  MAX_VOICE_SAMPLE_BYTES,
  VOICE_SAMPLE_MAX_SUMMARY_WORDS,
  clampWords,
  hasAllowedVoiceSampleExtension,
} from '../src/lib/voice-sample';

describe('voice-sample helpers (Track 6)', () => {
  it('MAX_VOICE_SAMPLE_BYTES is 10 MB', () => {
    expect(MAX_VOICE_SAMPLE_BYTES).toBe(10 * 1024 * 1024);
  });

  it('accepts the documented audio mime types', () => {
    for (const mime of [
      'audio/mpeg',
      'audio/mp3',
      'audio/mp4',
      'audio/m4a',
      'audio/x-m4a',
      'audio/wav',
      'audio/wave',
      'audio/x-wav',
    ]) {
      expect(ALLOWED_VOICE_SAMPLE_CONTENT_TYPES.has(mime)).toBe(true);
    }
  });

  it('rejects non-audio mime types', () => {
    for (const mime of [
      'image/png',
      'video/mp4',
      'application/octet-stream',
      'audio/ogg',
      'audio/flac',
    ]) {
      expect(ALLOWED_VOICE_SAMPLE_CONTENT_TYPES.has(mime)).toBe(false);
    }
  });

  it('hasAllowedVoiceSampleExtension matches .m4a / .mp3 / .wav (case-insensitive)', () => {
    expect(hasAllowedVoiceSampleExtension('clip.m4a')).toBe(true);
    expect(hasAllowedVoiceSampleExtension('CLIP.M4A')).toBe(true);
    expect(hasAllowedVoiceSampleExtension('voice.mp3')).toBe(true);
    expect(hasAllowedVoiceSampleExtension('rec.wav')).toBe(true);
    expect(hasAllowedVoiceSampleExtension('rec.WAV')).toBe(true);
  });

  it('hasAllowedVoiceSampleExtension rejects other extensions', () => {
    expect(hasAllowedVoiceSampleExtension('clip.ogg')).toBe(false);
    expect(hasAllowedVoiceSampleExtension('clip.flac')).toBe(false);
    expect(hasAllowedVoiceSampleExtension('clip.mp4')).toBe(false);
    expect(hasAllowedVoiceSampleExtension('clip')).toBe(false);
    expect(hasAllowedVoiceSampleExtension('')).toBe(false);
  });

  it('lists exactly .m4a / .mp3 / .wav as allowed extensions', () => {
    expect(Array.from(ALLOWED_VOICE_SAMPLE_EXTENSIONS)).toEqual([
      '.m4a',
      '.mp3',
      '.wav',
    ]);
  });

  it('clampWords leaves short text unchanged', () => {
    expect(clampWords('warm and direct', 120)).toBe('warm and direct');
  });

  it('clampWords truncates with an ellipsis when over the cap', () => {
    const long = Array.from({ length: 200 }, (_, i) => `w${i}`).join(' ');
    const out = clampWords(long, 120);
    const words = out.split(' ');
    expect(words.length).toBe(120);
    expect(out.endsWith('…')).toBe(true);
  });

  it('clampWords collapses whitespace', () => {
    expect(clampWords('  one\ttwo\n\nthree   ', 10)).toBe('one two three');
  });

  it('VOICE_SAMPLE_MAX_SUMMARY_WORDS is 120 (per PARALLEL_TRACKS.md)', () => {
    expect(VOICE_SAMPLE_MAX_SUMMARY_WORDS).toBe(120);
  });
});
