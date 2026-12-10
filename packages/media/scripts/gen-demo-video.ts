// One-off demo-asset generator for the AR demo catalogue. For one listing it:
//   1. center-crops each square (1600x1600) source photo to 16:9,
//   2. generates ONE production Veo clip per photo (veo.ts generateClip with the
//      cropped photo as first_frame — exactly what an agent's video does),
//   3. assembles via the real assemble(): listing overlay + Golden Hour music +
//      es voiceover (PaolaBlasi + spelled numbers) + a Realtor closing card that
//      points at the product site.
// Not part of the app. Veo clips are cached under /tmp/demo-clips-<slug> and
// reused on re-run (set REUSE_CLIPS_DIR to skip Veo entirely — used to
// re-assemble the hero from its existing clips without re-spending).
//
// Usage: tsx scripts/gen-demo-video.ts <slug> <out.mp4>
import { readFile, copyFile, mkdir, readdir, unlink } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import sharp from 'sharp';
import { generateClip, buildPrompt } from '../src/veo';
import { assemble, FFMPEG_PATH, FFPROBE_PATH } from '../src/assemble';
import { renderOverlayPng } from '../src/overlay';
import { getDefaultTrackForVibe, localMusicAssetPath, beatsFromBpm } from '../src/music';
import { generateVoiceover } from '../src/voiceover';
import { localeToLang } from '../src/voiceover-i18n';
import { DEFAULT_CLOSING_TEMPLATE } from '../src/closing-templates';
import type { ListingMeta, AgentCard, Vibe } from '../src/types';

const execFileP = promisify(execFile);

const VIBE: Vibe = 'cinematic';

// This script only ever runs from source via tsx (it is not bundled), so
// `import.meta.url` is the real file URL and everything resolves off it. Keeps
// the script working regardless of where the repo is checked out.
const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PKG_ROOT = join(SCRIPT_DIR, '..'); // packages/pipeline
const SAAS_ROOT = join(PKG_ROOT, '..', '..'); // saas

// Shared closing card for every demo video — Realtor brand pointing at the
// product site (the contact line renders the URL). The avatar is the Realtor
// mark (rasterized from the web app's SVG) instead of an initial letter.
const AGENT_CARD: AgentCard = {
  displayName: 'Realtor',
  email: 'example.com',
};
const LOGO_SVG = join(SAAS_ROOT, 'apps/web/public/brand/reeltor-mark.svg');

// Per-listing meta, mirroring CATALOGUE_AR. `price` matches what production
// emits — formatMoney(priceCents, currency, 'es-AR') → "<CODE> <es-grouped>".
// `address` is the street part (spoken/overlaid), `city` the neighbourhood.
interface DemoListing extends ListingMeta {
  photoCount: number;
}
const DEMO_LISTINGS: Record<string, DemoListing> = {
  'demo-palermo-soho-loft': {
    address: 'Honduras 4800', city: 'Palermo Soho, CABA', price: 'ARS 24.500.000',
    currency: 'ARS', beds: 2, baths: 1, sqm: 68, neighborhood: 'Palermo Soho',
    propertyType: 'apartment', photoCount: 5,
  },
  'demo-recoleta-clasico': {
    address: 'Avenida Callao 1200', city: 'Recoleta, CABA', price: 'USD 320.000',
    currency: 'USD', beds: 3, baths: 2, sqm: 110, neighborhood: 'Recoleta',
    propertyType: 'apartment', photoCount: 5,
  },
  'demo-belgrano-r-casa': {
    address: 'Juramento 2500', city: 'Belgrano R, CABA', price: 'USD 540.000',
    currency: 'USD', beds: 4, baths: 3, sqm: 220, neighborhood: 'Belgrano R',
    propertyType: 'house', photoCount: 5,
  },
  'demo-palermo-hollywood-alquiler': {
    address: 'Bonpland 1700', city: 'Palermo Hollywood, CABA', price: 'ARS 850.000',
    currency: 'ARS', beds: 1, baths: 1, sqm: 45, neighborhood: 'Palermo Hollywood',
    propertyType: 'apartment', photoCount: 4,
  },
  'demo-villa-crespo-ph': {
    address: 'Vera 600', city: 'Villa Crespo, CABA', price: 'USD 195.000',
    currency: 'USD', beds: 2, baths: 1, sqm: 72, neighborhood: 'Villa Crespo',
    propertyType: 'ph', photoCount: 4,
  },
};

// Seed photos are ~66 MB of source JPEGs — kept out of git (see .gitignore) and
// carried between machines by hand. DEMO_SEED_DIR overrides the location.
const SEED_ROOT =
  process.env.DEMO_SEED_DIR ?? join(PKG_ROOT, '.demo-assets/seed/demo/ar');
const photosDir = (slug: string) => join(SEED_ROOT, slug);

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

// Center-crop a 1600x1600 square to 16:9 (1600x900) so Veo gets no pillarbox.
async function cropTo169(src: string, dst: string): Promise<void> {
  await execFileP(FFMPEG_PATH, [
    '-y', '-i', src, '-vf', 'crop=1600:900:0:350', '-q:v', '2', dst,
  ]);
}

function dataUrl(path: string, bytes: Buffer): string {
  const mime = path.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg';
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

async function getClipPaths(slug: string, meta: DemoListing): Promise<string[]> {
  const reuse = process.env.REUSE_CLIPS_DIR;
  if (reuse) {
    const files = (await readdir(reuse))
      .filter((f) => /^clip-\d+\.mp4$/.test(f))
      .sort();
    console.error(`[gen] reusing ${files.length} clips from ${reuse}`);
    return files.map((f) => join(reuse, f));
  }
  const clipsDir = `/tmp/demo-clips-${slug}`;
  const cropsDir = `/tmp/demo-crops-${slug}`;
  await mkdir(clipsDir, { recursive: true });
  await mkdir(cropsDir, { recursive: true });
  const prompt = buildPrompt(VIBE);
  const clips: string[] = [];
  for (let i = 1; i <= meta.photoCount; i++) {
    const clipOut = join(clipsDir, `clip-${i}.mp4`);
    if (existsSync(clipOut)) {
      console.error(`[gen] clip ${i} exists, skipping Veo → ${clipOut}`);
      clips.push(clipOut);
      continue;
    }
    const photo = join(photosDir(slug), `photo-${i}.jpg`);
    const cropped = join(cropsDir, `photo-${i}.jpg`);
    await cropTo169(photo, cropped);
    const bytes = await readFile(cropped);
    console.error(`[gen] ${slug} clip ${i}/${meta.photoCount} — Veo from photo-${i}`);
    const { localPath } = await generateClip({ prompt, imageUrl: dataUrl(cropped, bytes) });
    await copyFile(localPath, clipOut);
    clips.push(clipOut);
  }
  return clips;
}

async function main() {
  const [slug, outPath, langArg] = process.argv.slice(2);
  if (!slug || !outPath) throw new Error('usage: gen-demo-video <slug> <out.mp4> [lang=es]');
  const meta = DEMO_LISTINGS[slug];
  if (!meta) throw new Error(`unknown slug: ${slug}`);
  const lang = localeToLang(langArg ?? 'es'); // 'es' | 'en' | 'pt'

  const clipPaths = await getClipPaths(slug, meta);
  const cleanup: string[] = [];

  // Realtor mark (rasterized SVG) as the closing-card avatar, in place of the
  // initial letter. Falls back to the letter avatar if rasterization fails.
  const agentCard: AgentCard = { ...AGENT_CARD };
  try {
    agentCard.avatarPng = await sharp(await readFile(LOGO_SVG)).resize(512, 512).png().toBuffer();
  } catch (e) {
    console.error('[gen] logo rasterize failed, using letter avatar:', (e as Error).message);
  }

  // Overlay (1920x1080) downscaled to the 720p clip height so the bottom-left
  // card stays in frame; stage-2 upscales the composited body back to 1080p.
  const CLIP_H = Number(process.env.DEMO_CLIP_HEIGHT ?? 720);
  const overlayRaw = await renderOverlayPng(meta, {});
  const overlayPng =
    CLIP_H === 1080
      ? overlayRaw
      : await sharp(overlayRaw).resize(Math.round((CLIP_H * 16) / 9), CLIP_H).png().toBuffer();

  let voPath: string | undefined;
  try {
    voPath = (await generateVoiceover(meta, lang)) ?? undefined;
    if (voPath) {
      cleanup.push(voPath);
      console.error(`[gen] voiceover generated (${lang})`);
    }
  } catch (e) {
    console.error('[gen] voiceover skipped:', (e as Error).message);
  }
  const voiceoverDuration = voPath ? await probeAudioSeconds(voPath) : undefined;

  const track = getDefaultTrackForVibe(VIBE);
  const musicPath = track ? localMusicAssetPath(track.id) : undefined;
  const beatTimestamps = track ? beatsFromBpm(track.bpm, track.durationSeconds) : undefined;

  const { master16x9Path } = await assemble({
    clipPaths,
    overlayPng,
    voiceoverMp3: voPath,
    voiceoverDuration,
    musicMp3: musicPath,
    agentCard,
    closingCardTemplate: DEFAULT_CLOSING_TEMPLATE,
    beatTimestamps,
    lang,
  });

  await copyFile(master16x9Path, outPath);
  console.error(`[gen] done → ${outPath}`);
  for (const f of cleanup) await unlink(f).catch(() => {});
}

main().catch((e) => {
  console.error('[gen] FAILED:', e?.stack ?? e?.message ?? e);
  process.exit(1);
});
