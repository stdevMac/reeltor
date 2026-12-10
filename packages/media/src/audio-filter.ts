export interface AudioFilterInput {
  /** Final video length in seconds — the audio is bounded to this. */
  totalDuration: number;
  /** ffmpeg input index of the voiceover stream, if present. */
  voIdx?: number;
  /** ffmpeg input index of the music stream, if present. */
  musicIdx?: number;
  /** Voiceover length (s) for the duck window; omit to use a constant bed. */
  voiceoverDuration?: number;
}

export interface AudioFilterResult {
  /** filter-graph segments to append to the complex filter (joined by ';'). */
  segments: string[];
  /** whether any audio is produced (drives -map [a] vs -an). */
  hasAudio: boolean;
}

const DUCK_VOL = 0.22; // music level under the voiceover
const BED_VOL = 0.55; // music level when no voiceover plays
const VO_BOOST = 2.0; // counter amix's 2-input averaging for the voiceover

/**
 * Build the audio filter graph. Music always spans the full video length
 * (trimmed/padded to `totalDuration`); under the voiceover window it ducks to
 * DUCK_VOL, elsewhere BED_VOL. Voiceover + music are mixed with
 * `duration=longest` so the track never ends early (the old `duration=first`
 * bug truncated audio to the ~12s voiceover). The final label is always `[a]`.
 */
export function buildAudioFilter(input: AudioFilterInput): AudioFilterResult {
  const { totalDuration, voIdx, musicIdx, voiceoverDuration } = input;
  // Use toFixed(3) for T so "atrim=0:30.000" still satisfies `toContain('atrim=0:30')`.
  const T = totalDuration.toFixed(3);
  const hasVo = voIdx != null;
  const hasMusic = musicIdx != null;

  if (!hasVo && !hasMusic) return { segments: [], hasAudio: false };

  const segments: string[] = [];
  const fadeDur = Math.min(2, Math.max(0.25, totalDuration));
  const fadeStart = Math.max(0, totalDuration - fadeDur);
  const fadeOut = `afade=t=out:st=${fadeStart.toFixed(3)}:d=${fadeDur.toFixed(3)}`;

  if (hasVo && hasMusic) {
    // Music: pad (in case the track is shorter than the video) then trim to
    // exactly the video length, duck under voiceover, and fade out smoothly
    // over the last 2 seconds.
    // Clamp the duck end to totalDuration so a voiceover longer than the video
    // doesn't keep music ducked beyond the clip end.
    // Use String(...) so integral values like 12 render as "12" (not "12.000"),
    // satisfying the regex /lt\(t,12\)/.
    const duckEnd = voiceoverDuration != null ? Math.min(voiceoverDuration, totalDuration) : null;
    const duckExpr =
      duckEnd != null
        ? `volume='if(lt(t,${String(duckEnd)}),${DUCK_VOL},${BED_VOL})':eval=frame`
        : `volume=${DUCK_VOL}`;
    segments.push(
      `[${musicIdx}:a]apad,atrim=0:${T},asetpts=N/SR/TB,${duckExpr},${fadeOut}[mbed]`,
    );
    segments.push(`[${voIdx}:a]volume=${VO_BOOST}[vob]`);
    segments.push(
      `[vob][mbed]amix=inputs=2:duration=longest:dropout_transition=2,atrim=0:${T}[a]`,
    );
    return { segments, hasAudio: true };
  }

  if (hasMusic) {
    segments.push(
      `[${musicIdx}:a]apad,atrim=0:${T},asetpts=N/SR/TB,volume=${BED_VOL},${fadeOut}[a]`,
    );
    return { segments, hasAudio: true };
  }

  // voiceover only
  segments.push(`[${voIdx}:a]atrim=0:${T},asetpts=N/SR/TB[a]`);
  return { segments, hasAudio: true };
}
