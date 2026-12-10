#!/usr/bin/env node
/**
 * i18n dash sweep — reports and (with --write) fixes em dashes (U+2014) and
 * en dashes (U+2013) in the message catalogs.
 *
 * Policy: both dashes are banned in user-facing copy (AI-tell / typographic
 * noise). Whitelist: marketing.pricing.custom.period — a "—" layout sentinel
 * on the pricing page.
 *
 * This is NOT a blind find-and-replace. --write applies a rules table and
 * refuses to touch any value it cannot fully resolve, printing those for
 * manual review instead:
 *   R1  leading "— " (signatures like "— Realtor")          -> drop the dash
 *   R2  label-price " — $24" / " — US$ 59" / " — 3"         -> " · "
 *   R3  clause-level " — x": lowercase right side -> ", "; otherwise -> ": "
 *   R4  en-dash range between non-space chars ("10–20")     -> hyphen "10-20"
 *   R5  spaced en-dash " – " (used as an em dash)           -> same as R3
 *
 * Usage:
 *   node scripts/i18n-dash-sweep.mjs           # report; exit 1 if violations
 *   node scripts/i18n-dash-sweep.mjs --write   # apply rules; exit 1 if any
 *                                              # value needs manual review
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const MESSAGES_DIR = join(HERE, '..', 'packages', 'i18n', 'src', 'messages');
const LOCALES = ['en', 'es-AR', 'pt-BR'];
const WHITELIST = new Set(['marketing.pricing.custom.period']);
const WRITE = process.argv.includes('--write');

const DASH = /[–—]/;

/** ", " when the next char is a lowercase letter, ": " otherwise. */
function clauseJoin(next) {
  const isLetter = next.toLowerCase() !== next.toUpperCase();
  const isLower = isLetter && next === next.toLowerCase();
  return (isLower ? ', ' : ': ') + next;
}

function transform(value) {
  let v = value;
  // R1: leading em dash at start of value or of a line (signatures).
  v = v.replace(/(^|\n)—\s*/g, '$1');
  // R2: " — " directly before a price or number reads as a label separator.
  v = v.replace(/ — (?=US\$|\$|\d)/g, ' · ');
  // R3: clause-level " — ".
  v = v.replace(/ — (\S)/g, (_, c) => clauseJoin(c));
  // R4: en-dash range glued between two non-space chars.
  v = v.replace(/(\S)–(\S)/g, '$1-$2');
  // R5: spaced en-dash used as an em dash.
  v = v.replace(/ – (\S)/g, (_, c) => clauseJoin(c));
  return v;
}

function walk(node, path, fn) {
  for (const [key, val] of Object.entries(node)) {
    const p = path ? `${path}.${key}` : key;
    if (typeof val === 'string') fn(p, val, node, key);
    else if (val && typeof val === 'object') walk(val, p, fn);
  }
}

let totalViolations = 0;
let totalUnresolved = 0;

for (const locale of LOCALES) {
  const file = join(MESSAGES_DIR, `${locale}.json`);
  const json = JSON.parse(readFileSync(file, 'utf8'));
  const violations = [];
  const unresolved = [];
  let fixed = 0;

  walk(json, '', (path, value, parent, key) => {
    if (WHITELIST.has(path)) return;
    if (!DASH.test(value)) return;
    violations.push({ path, value });
    if (WRITE) {
      const next = transform(value);
      if (DASH.test(next)) {
        // Rules could not fully resolve it (e.g. "word—word", stray "–").
        // Leave the ORIGINAL untouched so manual review sees it unmodified.
        unresolved.push({ path, value });
      } else {
        parent[key] = next;
        fixed += 1;
      }
    }
  });

  if (WRITE) {
    writeFileSync(file, JSON.stringify(json, null, 2) + '\n');
    console.log(`${locale}: fixed ${fixed}, needs manual review ${unresolved.length}`);
    for (const u of unresolved) {
      console.log(`  MANUAL ${locale} | ${u.path} | ${JSON.stringify(u.value)}`);
    }
  } else {
    for (const v of violations) {
      console.log(`${locale} | ${v.path} | ${JSON.stringify(v.value)}`);
    }
    console.log(`${locale}: ${violations.length} violating keys`);
  }

  totalViolations += violations.length;
  totalUnresolved += unresolved.length;
}

process.exit(WRITE ? (totalUnresolved > 0 ? 1 : 0) : (totalViolations > 0 ? 1 : 0));
