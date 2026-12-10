import { describe, it, expect } from 'vitest';
import { snapToBeat, MUSIC_CATALOG, getMusicTrack, beatsFromBpm } from '../src/music';

describe('MUSIC_CATALOG', () => {
  it('has at least one track per mood', () => {
    const moods = new Set(MUSIC_CATALOG.map((t) => t.mood));
    expect(moods).toContain('upbeat');
    expect(moods).toContain('elegant');
    expect(moods).toContain('modern');
    expect(moods).toContain('calm');
  });

  it('getMusicTrack returns track by id', () => {
    const first = MUSIC_CATALOG[0]!;
    expect(getMusicTrack(first.id)).toEqual(first);
  });

  it('getMusicTrack returns undefined for unknown id', () => {
    expect(getMusicTrack('nonexistent')).toBeUndefined();
  });
});

describe('snapToBeat', () => {
  const beats = [0, 0.5, 1.0, 1.5, 2.0, 2.5, 3.0];

  it('snaps a target time to the nearest beat within tolerance', () => {
    expect(snapToBeat(0.6, beats, 0.3)).toBe(0.5);
    expect(snapToBeat(1.1, beats, 0.3)).toBe(1.0);
    expect(snapToBeat(2.4, beats, 0.3)).toBe(2.5);
  });

  it('returns the original value when no beat is within tolerance', () => {
    const sparseBeats = [0, 2.0, 4.0];
    expect(snapToBeat(1.0, sparseBeats, 0.3)).toBe(1.0);
  });

  it('handles empty beats array', () => {
    expect(snapToBeat(1.0, [], 0.3)).toBe(1.0);
  });
});

describe('beatsFromBpm', () => {
  it('generates beat timestamps from BPM', () => {
    const beats = beatsFromBpm(120, 2);
    // 120 BPM = beat every 0.5s, so beats at 0, 0.5, 1.0, 1.5
    expect(beats).toEqual([0, 0.5, 1.0, 1.5]);
  });
});
