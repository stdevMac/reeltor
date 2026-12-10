// One-off demo-asset assembler: stitches the per-photo Veo clips into the
// market hero exactly the way process-video.ts does — production assemble()
// with overlay + closing card + cinematic-default music + es voiceover.
// Not part of the app. Usage:
//   tsx scripts/assemble-demo-hero.ts <out.mp4> <clip1> <clip2> ...
import { copyFile, unlink } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { assemble, FFPROBE_PATH } from '../src/assemble';
import { renderOverlayPng } from '../src/overlay';
import { getDefaultTrackForVibe, localMusicAssetPath, beatsFromBpm } from '../src/music';
import { generateVoiceover } from '../src/voiceover';
import { localeToLang } from '../src/voiceover-i18n';
import { DEFAULT_CLOSING_TEMPLATE } from '../src/closing-templates';
import type { ListingMeta, AgentCard, Vibe } from '../src/types';

const execFileP = promisify(execFile);

async function probeAudioSeconds(path: string): Promise<number | undefined> {
  try {
    const { stdout } = await execFileP(FFPROBE_PATH, [
      '-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', path,
    ]);
    const n = Number(stdout.trim());
    return Number.isFinite(n) ? n : undefined;
  } catch {
    return undefined;
  }
}

// Palermo Soho loft — mirrors the CATALOGUE_AR entry the seeder inserts.
const VIBE: Vibe = 'cinematic';
const LANG = localeToLang('es-AR'); // 'es'
const listingMeta: ListingMeta = {
  address: 'Honduras 4800',
  city: 'Palermo Soho, CABA',
  // Production builds this via formatMoney(priceCents, 'ARS', 'es-AR') →
  // "<CODE> <grouped>". Match it so spellPriceEs reads the currency + amount.
  price: 'ARS 24.500.000',
  currency: 'ARS',
  beds: 2,
  baths: 1,
  sqm: 68,
  neighborhood: 'Palermo Soho',
  propertyType: 'apartment',
};
// Demo agent — matches seedDemoAccount's agentProfile (no brand/phone/avatar).
const agentCard: AgentCard = {
  displayName: 'Realtor Demo',
  email: 'demo@reeltor.local',
};

async function main() {
  const [outPath, ...clipPaths] = process.argv.slice(2);
  if (!outPath || clipPaths.length === 0) {
    throw new Error('usage: assemble-demo-hero <out.mp4> <clip1> <clip2> ...');
  }
  const cleanup: string[] = [];

  // Overlay (listing card composited over the body). renderOverlayPng emits a
  // 1920x1080 PNG; assemble composites it at 0:0 over the clip-resolution body.
  // The local Veo clips come back 720p, so a 1080p overlay would push the
  // bottom-left card off-frame. Match the overlay to the clip height (720p) so
  // it aligns; stage-2 then upscales the composited body to 1080p as usual.
  // (In prod the clips are 1080p and this resize is a no-op-equivalent.)
  const CLIP_H = Number(process.env.DEMO_CLIP_HEIGHT ?? 720);
  const overlayRaw = await renderOverlayPng(listingMeta, {});
  const overlayPng =
    CLIP_H === 1080
      ? overlayRaw
      : await sharp(overlayRaw).resize(Math.round((CLIP_H * 16) / 9), CLIP_H).png().toBuffer();

  // Voiceover (es) — same as process-video; degrade gracefully if creds fail.
  let voPath: string | undefined;
  try {
    voPath = (await generateVoiceover(listingMeta, LANG)) ?? undefined;
    if (voPath) {
      cleanup.push(voPath);
      console.error('[asm] voiceover generated');
    }
  } catch (e) {
    console.error('[asm] voiceover skipped:', (e as Error).message);
  }
  const voiceoverDuration = voPath ? await probeAudioSeconds(voPath) : undefined;

  // Music: the cinematic-vibe default track (elegant-01 "Golden Hour").
  const track = getDefaultTrackForVibe(VIBE);
  const musicPath = track ? localMusicAssetPath(track.id) : undefined;
  const beatTimestamps =
    track ? beatsFromBpm(track.bpm, track.durationSeconds) : undefined;
  console.error(`[asm] music: ${track?.id ?? 'none'}`);

  const { master16x9Path } = await assemble({
    clipPaths,
    overlayPng,
    voiceoverMp3: voPath,
    voiceoverDuration,
    musicMp3: musicPath,
    agentCard,
    closingCardTemplate: DEFAULT_CLOSING_TEMPLATE,
    beatTimestamps,
    lang: LANG,
  });

  await copyFile(master16x9Path, outPath);
  console.error(`[asm] done → ${outPath}`);
  for (const f of cleanup) await unlink(f).catch(() => {});
}

main().catch((e) => {
  console.error('[asm] FAILED:', e?.stack ?? e?.message ?? e);
  process.exit(1);
});
