// One-off demo-asset generator: drives the REAL production veo.ts generateClip
// (frame_type:'first_frame' via OpenRouter) so the clip's first frame IS the
// source photo — exactly what an agent's video does. Not part of the app.
//
// Usage: tsx scripts/gen-demo-clip.ts <imagePath> <outMp4Path>
import { readFile, copyFile } from 'node:fs/promises';
import { generateClip, buildPrompt } from '../src/veo';

function dataUrlFor(path: string, bytes: Buffer): string {
  const ext = path.toLowerCase().split('.').pop();
  const mime = ext === 'png' ? 'image/png' : 'image/jpeg';
  return `data:${mime};base64,${bytes.toString('base64')}`;
}

async function main() {
  const [imagePath, outPath] = process.argv.slice(2);
  if (!imagePath || !outPath) throw new Error('usage: gen-demo-clip <image> <out.mp4>');
  const bytes = await readFile(imagePath);
  const imageUrl = dataUrlFor(imagePath, bytes);
  const prompt = buildPrompt('cinematic'); // exact production cinematic vibe
  console.error(`[gen] ${imagePath} (${(bytes.length / 1024).toFixed(0)} KB) → ${outPath}`);
  const { localPath } = await generateClip({ prompt, imageUrl });
  await copyFile(localPath, outPath);
  console.error(`[gen] done → ${outPath}`);
}

main().catch((e) => {
  console.error('[gen] FAILED:', e?.message ?? e);
  process.exit(1);
});
