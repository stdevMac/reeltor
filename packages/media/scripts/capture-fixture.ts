// Usage: pnpm -F @reeltor/pipeline exec tsx scripts/capture-fixture.ts <source> <url> <ISO2-country> <lang>
// Requires FIRECRAWL_API_KEY in env. Writes tests/scrapers/fixtures/<source>.html
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fetchUnlockedHtml } from '../src/scrapers/web-unlocker';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const [source, url, country, lang] = process.argv.slice(2);
if (!source || !url || !country || !lang) {
  throw new Error('args: <source> <url> <country> <lang>');
}
const html = await fetchUnlockedHtml(url, { country, languages: [lang] });
const out = path.resolve(__dirname, '../tests/scrapers/fixtures', `${source}.html`);
writeFileSync(out, html);
console.log(`wrote ${html.length} bytes → ${out}`);
