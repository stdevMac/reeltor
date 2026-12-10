import { existsSync } from 'node:fs';
import { putFile } from '../src/r2';
import { MUSIC_CATALOG, localMusicAssetPath } from '../src/music';

async function main() {
  let uploaded = 0;
  for (const track of MUSIC_CATALOG) {
    const src = localMusicAssetPath(track.id);
    if (!existsSync(src)) {
      console.error(`[seed-music] MISSING asset for ${track.id}: ${src}`);
      process.exitCode = 1;
      continue;
    }
    await putFile(track.r2Key, src, 'audio/mpeg');
    uploaded++;
    console.log(`[seed-music] uploaded ${track.id} → ${track.r2Key}`);
  }
  console.log(`[seed-music] done — ${uploaded}/${MUSIC_CATALOG.length} uploaded`);
}

main().catch((err) => {
  console.error('[seed-music] failed', err);
  process.exit(1);
});
