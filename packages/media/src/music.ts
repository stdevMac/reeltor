import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { resolvePipelineAssetFile } from './asset-paths';

/**
 * Absolute path to the committed CC0 source MP3 for a catalog track id.
 * Resolved through the shared candidate-dir resolver so it survives webpack
 * bundling (see asset-paths.ts); `PIPELINE_MUSIC_DIR` overrides.
 */
export function localMusicAssetPath(id: string): string {
  return resolvePipelineAssetFile(
    'assets/music',
    `${id}.mp3`,
    process.env.PIPELINE_MUSIC_DIR,
  );
}

/**
 * Load a catalog track's MP3 directly from local disk (`PIPELINE_MUSIC_DIR` or
 * bundled CC0 `assets/music/`). Returns `{ path, bytes }` or `null` if missing.
 * Zero R2/S3 seeding required!
 */
export async function loadLocalMusicTrack(
  id: string,
): Promise<{ path: string; bytes: Buffer } | null> {
  const path = localMusicAssetPath(id);
  if (!existsSync(path)) return null;
  const bytes = await readFile(path);
  return bytes.length > 0 ? { path, bytes } : null;
}

export type MusicMood = 'upbeat' | 'elegant' | 'modern' | 'calm';

export interface MusicTrack {
  id: string;
  name: string;
  mood: MusicMood;
  r2Key: string;
  durationSeconds: number;
  bpm: number;
}

export const VIBE_TO_MOOD: Record<string, MusicMood> = {
  cinematic: 'elegant',
  warm: 'calm',
  modern: 'upbeat',
};

export const MUSIC_CATALOG: MusicTrack[] = [
  // Original synthesized CC0-1.0 ambient tracks committed under assets/music/.
  // Track provenance + CC0 1.0 Public Domain dedication live in assets/music/LICENSES.md.
  { id: 'elegant-01', name: 'Golden Hour', mood: 'elegant', r2Key: 'music/elegant-01.mp3', durationSeconds: 30.15, bpm: 75 },
  { id: 'upbeat-01', name: 'City Lights', mood: 'upbeat', r2Key: 'music/upbeat-01.mp3', durationSeconds: 30.08, bpm: 110 },
  { id: 'modern-01', name: 'Clean Lines', mood: 'modern', r2Key: 'music/modern-01.mp3', durationSeconds: 30.09, bpm: 100 },
  { id: 'calm-01', name: 'Morning View', mood: 'calm', r2Key: 'music/calm-01.mp3', durationSeconds: 30.12, bpm: 90 },
];

export function getMusicTrack(id: string): MusicTrack | undefined {
  return MUSIC_CATALOG.find((t) => t.id === id);
}

export function getDefaultTrackForVibe(vibe: string): MusicTrack | undefined {
  const mood = VIBE_TO_MOOD[vibe];
  if (!mood) return undefined;
  return MUSIC_CATALOG.find((t) => t.mood === mood);
}

export function beatsFromBpm(bpm: number, durationSeconds: number): number[] {
  const interval = 60 / bpm;
  const beats: number[] = [];
  for (let t = 0; t < durationSeconds; t += interval) {
    beats.push(Math.round(t * 1000) / 1000);
  }
  return beats;
}

export function snapToBeat(
  target: number,
  beats: number[],
  tolerance: number,
): number {
  if (beats.length === 0) return target;
  let closest = target;
  let minDist = Infinity;
  for (const b of beats) {
    const dist = Math.abs(b - target);
    if (dist < minDist) {
      minDist = dist;
      closest = b;
    }
  }
  return minDist <= tolerance ? closest : target;
}
