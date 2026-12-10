// Print the exact VO script + render a standalone es voiceover for inspection.
import { copyFile } from 'node:fs/promises';
import { buildScript, generateVoiceover } from '../src/voiceover';
import { localeToLang } from '../src/voiceover-i18n';
import type { ListingMeta } from '../src/types';

const meta: ListingMeta = {
  address: 'Honduras 4800',
  city: 'Palermo Soho, CABA',
  price: 'ARS 24.500.000',
  currency: 'ARS',
  beds: 2,
  baths: 1,
  sqm: 68,
};
const lang = localeToLang('es-AR');
console.error('LANG:', lang);
console.error('SCRIPT:', JSON.stringify(buildScript(meta, lang)));
const out = process.argv[2];
if (out) {
  const p = await generateVoiceover(meta, lang);
  if (p) {
    await copyFile(p, out);
    console.error('VO →', out);
  }
}
