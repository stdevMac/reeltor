import { describe, it, expect } from 'vitest';
import { buildAudioFilter } from '../src/audio-filter';

describe('buildAudioFilter', () => {
  it('returns no audio when neither voiceover nor music present', () => {
    const r = buildAudioFilter({ totalDuration: 30 });
    expect(r.hasAudio).toBe(false);
    expect(r.segments).toEqual([]);
  });

  it('music only: trims to total length at bed volume, no duck window', () => {
    const r = buildAudioFilter({ totalDuration: 30, musicIdx: 5 });
    expect(r.hasAudio).toBe(true);
    const f = r.segments.join(';');
    expect(f).toContain('[5:a]');
    expect(f).toContain('atrim=0:30'); // bounded to video length
    expect(f).toContain('[a]'); // final label
    expect(f).not.toContain('amix'); // single source, no mix
  });

  it('voiceover only: passes through, bounded to total', () => {
    const r = buildAudioFilter({ totalDuration: 30, voIdx: 4 });
    expect(r.hasAudio).toBe(true);
    const f = r.segments.join(';');
    expect(f).toContain('[4:a]');
    expect(f).toContain('[a]');
    expect(f).not.toContain('amix');
  });

  it('vo + music: full-length music ducked under the voiceover window, longest mix', () => {
    const r = buildAudioFilter({
      totalDuration: 32,
      voIdx: 4,
      musicIdx: 5,
      voiceoverDuration: 12,
    });
    expect(r.hasAudio).toBe(true);
    const f = r.segments.join(';');
    // music trimmed/padded to the full video length
    expect(f).toContain('atrim=0:32');
    // ducked: low under the VO window (t<12), higher after
    expect(f).toMatch(/volume=.*lt\(t,12\).*0\.22.*0\.55/);
    // mixed with duration=longest (NOT first) so audio fills the whole video
    expect(f).toContain('amix=inputs=2:duration=longest');
    expect(f).not.toContain('duration=first');
    expect(f.endsWith('[a]')).toBe(true);
  });

  it('omits the duck window when voiceoverDuration is unknown', () => {
    const r = buildAudioFilter({ totalDuration: 32, voIdx: 4, musicIdx: 5 });
    const f = r.segments.join(';');
    // falls back to a constant bed level under the voiceover
    expect(f).toContain('amix=inputs=2:duration=longest');
  });

  it('applies a smooth 2-second musical fade-out at the end of music tracks', () => {
    const musicOnly = buildAudioFilter({ totalDuration: 30, musicIdx: 5 });
    expect(musicOnly.segments.join(';')).toContain('afade=t=out:st=28.000:d=2.000');

    const withVo = buildAudioFilter({
      totalDuration: 32,
      voIdx: 4,
      musicIdx: 5,
      voiceoverDuration: 12,
    });
    expect(withVo.segments.join(';')).toContain('afade=t=out:st=30.000:d=2.000');
  });
});
