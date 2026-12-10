#!/usr/bin/env node
// Production dependency licence gate and report for the pnpm monorepo.
//
//   node scripts/licenses/pnpm-licenses.mjs check
//   node scripts/licenses/pnpm-licenses.mjs report
//
// Options:
//   --root <dir>        monorepo root (default: two dirs up from this script)
//   --overrides <tsv>   overrides file (default: scripts/licenses/pnpm-overrides.tsv)
//   --require-installed fail if node_modules/.pnpm is absent
//
// Reads the pnpm-lock.yaml v9 production dependency closure across all
// `apps/*` and `packages/*` workspaces (excluding devDependencies), enforces:
//   1. Zero forbidden npm packages (ffmpeg-static, @ffmpeg-installer/*,
//      @ffprobe-installer/*, @kapso/whatsapp-cloud-api, stripe).
//   2. When node_modules/.pnpm is installed, reads every installed production
//      package's package.json licence & NOTICE file, evaluates SPDX expressions
//      (OR takes best branch, AND takes worst), enforces pnpm-overrides.tsv,
//      and ensures Apache-2.0 4(d) NOTICE coverage in root NOTICE.
//   3. Always checks required attributions in root NOTICE for known weak-copyleft,
//      attribution-required, and Apache-2.0 NOTICE dependencies present in the
//      lockfile (satori, sharp-libvips, caniuse-lite, @aws-sdk/*).

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..', '..');

export const PERMISSIVE = new Set([
  '0BSD',
  'Apache-2.0',
  'BlueOak-1.0.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'BSD-3-Clause-Clear',
  'BSL-1.0',
  'CC0-1.0',
  'ISC',
  'MIT',
  'MIT-0',
  'Python-2.0',
  'Unicode-3.0',
  'Unicode-DFS-2016',
  'Unlicense',
  'W3C',
  'WTFPL',
  'X11',
  'Zlib',
]);

const FORBIDDEN_LICENSES = [
  /^A?GPL(-|\+|$)/i,
  /^SSPL(-|$)/i,
  /^BUSL(-|$)/i,
  /^CC-.*-(NC|ND)(-|$)/i,
  /^Commons-Clause$/i,
  /^UNLICENSED$/i,
];

const FORBIDDEN_PACKAGE_PATTERNS = [
  { re: /^ffmpeg-static$/, reason: 'GPL-3.0 bundled ffmpeg binary; use system /usr/bin/ffmpeg in worker image' },
  { re: /^@ffmpeg-installer\//, reason: 'GPL-3.0 bundled ffmpeg binary; use system /usr/bin/ffmpeg in worker image' },
  { re: /^@ffprobe-installer\//, reason: 'GPL-3.0 bundled ffprobe binary; use system /usr/bin/ffprobe in worker image' },
  { re: /^@kapso\/whatsapp-cloud-api$/, reason: 'Commercial paid BSP dependency removed in OSS revamp' },
  { re: /^stripe$/, reason: 'SaaS billing dependency removed in OSS revamp' },
];

const LINKING_EXCEPTIONS = new Set([
  'Classpath-exception-2.0',
  'GCC-exception-3.1',
  'LLVM-exception',
]);

const RANK = { permissive: 0, review: 1, forbidden: 2 };
const PERMISSIVE_LOWER = new Set([...PERMISSIVE].map((id) => id.toLowerCase()));

export function classifyId(id) {
  if (PERMISSIVE_LOWER.has(id.toLowerCase())) return 'permissive';
  if (FORBIDDEN_LICENSES.some((p) => p.test(id))) return 'forbidden';
  return 'review';
}

export function normaliseLicense(value) {
  if (value == null) return null;
  if (Array.isArray(value)) {
    const parts = value.map(normaliseLicense).filter(Boolean);
    if (parts.length === 0) return null;
    return parts.length === 1 ? parts[0] : `(${parts.join(' OR ')})`;
  }
  if (typeof value === 'object') return normaliseLicense(value.type ?? null);
  const text = String(value).trim();
  if (!text) return null;
  return text.replace(/SEE LICEN[CS]E IN\s+\S+/gi, 'LicenseRef-see-file');
}

function tokenize(expression) {
  const tokens = [];
  const re = /\s*(\(|\)|[^\s()]+)/g;
  let match;
  while ((match = re.exec(expression)) !== null) {
    const raw = match[1];
    const upper = raw.toUpperCase();
    tokens.push(upper === 'AND' || upper === 'OR' || upper === 'WITH' ? upper : raw);
  }
  return tokens;
}

export function parseExpression(expression) {
  const tokens = tokenize(expression);
  let pos = 0;
  const peek = () => tokens[pos];
  const next = () => tokens[pos++];

  function parseOr() {
    const args = [parseAnd()];
    while (peek() === 'OR') {
      next();
      args.push(parseAnd());
    }
    return args.length === 1 ? args[0] : { op: 'OR', args };
  }
  function parseAnd() {
    const args = [parseWith()];
    while (peek() === 'AND') {
      next();
      args.push(parseWith());
    }
    return args.length === 1 ? args[0] : { op: 'AND', args };
  }
  function parseWith() {
    const node = parsePrimary();
    if (peek() === 'WITH') {
      next();
      const exception = next();
      if (!exception || exception === '(' || exception === ')') {
        throw new Error(`bad WITH clause in "${expression}"`);
      }
      return { ...node, exception };
    }
    return node;
  }
  function parsePrimary() {
    const token = next();
    if (token === '(') {
      const node = parseOr();
      if (next() !== ')') throw new Error(`unbalanced parentheses in "${expression}"`);
      return node;
    }
    if (!token || token === ')' || token === 'AND' || token === 'OR' || token === 'WITH') {
      throw new Error(`unexpected token ${token ?? '<end>'} in "${expression}"`);
    }
    return { id: token };
  }

  const tree = parseOr();
  if (pos !== tokens.length) throw new Error(`trailing tokens in "${expression}"`);
  return tree;
}

export function evaluate(expression) {
  let tree;
  try {
    tree = parseExpression(expression);
  } catch {
    return { category: 'review', ids: [expression] };
  }
  return evaluateNode(tree);
}

function evaluateNode(node) {
  if (node.id) {
    const base = node.id.replace(/\+$/, '');
    let category = classifyId(base);
    if (node.exception && category === 'forbidden' && LINKING_EXCEPTIONS.has(node.exception)) {
      category = 'review';
    }
    const label = node.exception ? `${node.id} WITH ${node.exception}` : node.id;
    return { category, ids: [label] };
  }
  const results = node.args.map(evaluateNode);
  if (node.op === 'OR') {
    return results.reduce((best, r) => (RANK[r.category] < RANK[best.category] ? r : best));
  }
  const worst = results.reduce((w, r) => (RANK[r.category] > RANK[w.category] ? r : w));
  return { category: worst.category, ids: results.flatMap((r) => r.ids) };
}

function globToRegExp(glob) {
  const escaped = glob.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`);
}

export function parseOverrides(text) {
  const rows = [];
  text.split(/\r?\n/).forEach((line, index) => {
    if (!line.trim() || line.trimStart().startsWith('#')) return;
    const [kind, pattern, license, reason] = line.split('\t');
    if (!['license', 'allow'].includes(kind) || !pattern || !license || !reason?.trim()) {
      throw new Error(`pnpm overrides line ${index + 1}: expected kind, package, license, reason`);
    }
    rows.push({ kind, pattern, license: license.trim(), reason: reason.trim(), re: globToRegExp(pattern), used: 0 });
  });
  return rows;
}

function stripQuotes(s) {
  const t = s.trim();
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1);
  }
  return t;
}

function splitNameVersion(spec) {
  const base = spec.includes('(') ? spec.slice(0, spec.indexOf('(')) : spec;
  const atIdx = base.lastIndexOf('@');
  if (atIdx <= 0) return { name: base, version: '0.0.0' };
  return { name: base.slice(0, atIdx), version: base.slice(atIdx + 1) };
}

/**
 * Parse pnpm-lock.yaml v9 and compute the exact production dependency closure
 * across all `apps/*` and `packages/*` workspace importers.
 */
export function collectProdPackagesFromLock(lockText) {
  const lines = lockText.split(/\r?\n/);
  let section = '';
  let curImporter = null;
  let curDepKind = null;
  let curSnap = null;
  let inSnapDeps = false;

  const prodRoots = [];
  const snapshots = new Map();

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line || line.startsWith('#')) continue;
    if (/^[a-zA-Z0-9_-]+:$/.test(line)) {
      section = line.slice(0, -1);
      curImporter = null;
      curDepKind = null;
      curSnap = null;
      inSnapDeps = false;
      continue;
    }

    if (section === 'importers') {
      const mImp = /^  ([^ ].*):$/.exec(line);
      if (mImp) {
        curImporter = stripQuotes(mImp[1]);
        curDepKind = null;
        continue;
      }
      const mKind = /^    (dependencies|optionalDependencies|devDependencies):$/.exec(line);
      if (mKind) {
        curDepKind = mKind[1];
        continue;
      }
      const isProdWorkspace =
        curImporter !== null &&
        (curImporter.startsWith('apps/') || curImporter.startsWith('packages/'));
      if (isProdWorkspace && (curDepKind === 'dependencies' || curDepKind === 'optionalDependencies')) {
        const mPkg = /^      ([^ ].*):$/.exec(line);
        if (mPkg) {
          const pkgName = stripQuotes(mPkg[1]);
          for (let j = i + 1; j < Math.min(i + 6, lines.length); j += 1) {
            const mVer = /^        version: (.+)$/.exec(lines[j]);
            if (mVer) {
              const ver = stripQuotes(mVer[1]);
              if (!ver.startsWith('link:')) {
                prodRoots.push(`${pkgName}@${ver}`);
              }
              break;
            }
          }
        }
      }
    } else if (section === 'snapshots') {
      const mSnap = /^  ([^ ].*):(\s*\{\})?$/.exec(line);
      if (mSnap) {
        curSnap = stripQuotes(mSnap[1]);
        snapshots.set(curSnap, []);
        inSnapDeps = false;
        continue;
      }
      const mSub = /^    (dependencies|optionalDependencies):$/.exec(line);
      if (mSub) {
        inSnapDeps = true;
        continue;
      }
      if (/^    [a-zA-Z]/.test(line)) {
        inSnapDeps = false;
        continue;
      }
      if (inSnapDeps && curSnap) {
        const mDep = /^      ([^:]+):\s*(.+)$/.exec(line);
        if (mDep) {
          const depName = stripQuotes(mDep[1]);
          const depVer = stripQuotes(mDep[2]);
          snapshots.get(curSnap).push(`${depName}@${depVer}`);
        }
      }
    }
  }

  const visited = new Set();
  const queue = [...prodRoots];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (visited.has(cur)) continue;
    visited.add(cur);
    const base = cur.includes('(') ? cur.slice(0, cur.indexOf('(')) : cur;
    const children = snapshots.get(cur) ?? snapshots.get(base) ?? [];
    for (const child of children) {
      if (!visited.has(child)) queue.push(child);
    }
  }

  const distinct = new Map();
  for (const spec of visited) {
    const { name, version } = splitNameVersion(spec);
    const id = `${name}@${version}`;
    if (!distinct.has(id)) {
      distinct.set(id, { id, name, version });
    }
  }
  return [...distinct.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

const NOTICE_FILE = /^NOTICE(\.(txt|md))?$/i;

function indexInstalledPnpmStore(rootDir) {
  const storeDir = path.join(rootDir, 'node_modules', '.pnpm');
  if (!existsSync(storeDir)) return null;

  const index = new Map();
  const entries = readdirSync(storeDir);
  for (const entry of entries) {
    if (entry.startsWith('.')) continue;
    const nmDir = path.join(storeDir, entry, 'node_modules');
    if (!existsSync(nmDir)) continue;
    let items;
    try {
      items = readdirSync(nmDir);
    } catch {
      continue;
    }
    for (const item of items) {
      if (item.startsWith('.')) continue;
      const full = path.join(nmDir, item);
      if (item.startsWith('@')) {
        let scoped;
        try {
          scoped = readdirSync(full);
        } catch {
          continue;
        }
        for (const sub of scoped) {
          readInstalledPkg(path.join(full, sub), `${item}/${sub}`, index);
        }
      } else {
        readInstalledPkg(full, item, index);
      }
    }
  }
  return index;
}

function readInstalledPkg(pkgDir, name, index) {
  const manifestPath = path.join(pkgDir, 'package.json');
  if (!existsSync(manifestPath)) return;
  try {
    const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
    if (!pkg.version) return;
    const id = `${name}@${pkg.version}`;
    if (index.has(id)) return;
    const license = normaliseLicense(pkg.license ?? pkg.licenses ?? null);
    let notice = null;
    try {
      notice = readdirSync(pkgDir).find((f) => NOTICE_FILE.test(f)) ?? null;
    } catch {
      notice = null;
    }
    index.set(id, { license, notice });
  } catch {
    // skip unreadable manifest
  }
}

const NAME_CHARS = 'A-Za-z0-9._~@/-';

export function mentionsName(text, name) {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^${NAME_CHARS}]|://)${escaped}(?:\\.?(?:[^${NAME_CHARS}]|$))`, 'm').test(text);
}

function parseArgs(argv) {
  const opts = {
    mode: argv[0],
    rootDir: DEFAULT_ROOT,
    overridesPath: path.join(HERE, 'pnpm-overrides.tsv'),
    requireInstalled: false,
  };
  for (let i = 1; i < argv.length; i += 1) {
    if (argv[i] === '--root') opts.rootDir = path.resolve(argv[++i]);
    else if (argv[i] === '--overrides') opts.overridesPath = path.resolve(argv[++i]);
    else if (argv[i] === '--require-installed') opts.requireInstalled = true;
    else throw new Error(`unknown argument ${argv[i]}`);
  }
  if (!['check', 'report'].includes(opts.mode)) {
    throw new Error('usage: pnpm-licenses.mjs check|report [--root DIR] [--overrides TSV] [--require-installed]');
  }
  return opts;
}

function main(argv) {
  const opts = parseArgs(argv);
  const lockPath = path.join(opts.rootDir, 'pnpm-lock.yaml');
  if (!existsSync(lockPath)) {
    throw new Error(`missing pnpm-lock.yaml at ${lockPath}`);
  }
  const overrides = parseOverrides(readFileSync(opts.overridesPath, 'utf8'));
  const prodPackages = collectProdPackagesFromLock(readFileSync(lockPath, 'utf8'));
  const installed = indexInstalledPnpmStore(opts.rootDir);

  if (opts.requireInstalled && !installed) {
    console.error('pnpm-licenses: FAIL: node_modules/.pnpm is not installed (run pnpm install first)');
    return 1;
  }

  const errors = [];

  // 1. Always enforce forbidden package list across the lockfile production graph.
  for (const pkg of prodPackages) {
    for (const rule of FORBIDDEN_PACKAGE_PATTERNS) {
      if (rule.re.test(pkg.name)) {
        errors.push(`${pkg.id}: forbidden production dependency (${rule.reason})`);
      }
    }
  }

  // 2. Always verify root NOTICE covers key lockfile dependencies that carry
  //    MPL-2.0, LGPL-3.0, CC-BY-4.0, or Apache-2.0 NOTICE requirements.
  const noticePath = path.join(opts.rootDir, 'NOTICE');
  const rootNotice = existsSync(noticePath) ? readFileSync(noticePath, 'utf8') : '';
  if (!rootNotice) {
    errors.push('root NOTICE file is missing');
  } else {
    const requiredNoticeMarkers = [
      { match: (p) => p.name === 'satori', marker: 'satori', label: 'satori (MPL-2.0)' },
      { match: (p) => p.name.startsWith('@img/sharp-libvips-'), marker: 'sharp-libvips', label: '@img/sharp-libvips-* (LGPL-3.0)' },
      { match: (p) => p.name === 'caniuse-lite', marker: 'caniuse-lite', label: 'caniuse-lite (CC-BY-4.0)' },
      { match: (p) => p.name === '@aws-sdk/client-s3', marker: '@aws-sdk/client-s3', label: '@aws-sdk/client-s3 (Apache-2.0 NOTICE)' },
    ];
    for (const req of requiredNoticeMarkers) {
      if (prodPackages.some(req.match) && !mentionsName(rootNotice, req.marker)) {
        errors.push(`root NOTICE must attribute ${req.label}`);
      }
    }
  }

  // 3. When node_modules/.pnpm is installed, inspect every installed prod package's
  //    SPDX licence expression and NOTICE file.
  let inspectedCount = 0;
  const rows = [];
  for (const pkg of prodPackages) {
    const disk = installed?.get(pkg.id) ?? null;
    let license = disk?.license ?? null;
    let source = license ? 'package.json' : null;
    if (!license) {
      const ov = overrides.find((o) => o.kind === 'license' && o.re.test(pkg.name));
      if (ov) {
        ov.used += 1;
        license = ov.license;
        source = 'override';
      }
    }
    if (disk) {
      inspectedCount += 1;
      if (!license) {
        errors.push(`${pkg.id}: no licence declared in package.json (add a license row in pnpm-overrides.tsv)`);
      } else {
        const { category, ids } = evaluate(license);
        if (category === 'forbidden') {
          errors.push(`${pkg.id}: "${license}" is forbidden in production dependencies (${ids.join(', ')})`);
        } else if (category === 'review') {
          const allow = overrides.find((o) => o.kind === 'allow' && o.re.test(pkg.name) && o.license === license);
          if (allow) {
            allow.used += 1;
          } else {
            errors.push(`${pkg.id}: "${license}" requires review (add an allow row in pnpm-overrides.tsv)`);
          }
        }
      }
      if (disk.notice && rootNotice) {
        const covered =
          mentionsName(rootNotice, pkg.name) ||
          (pkg.name.startsWith('@aws-sdk/') && mentionsName(rootNotice, '@aws-sdk/client-s3')) ||
          (pkg.name.startsWith('@smithy/') && rootNotice.includes('@smithy/*')) ||
          (pkg.name.startsWith('@opentelemetry/') && rootNotice.includes('@opentelemetry/*'));
        if (!covered) {
          errors.push(`${pkg.id}: ships ${disk.notice}; reproduce its notice in root NOTICE`);
        }
      }
    }
    rows.push({ ...pkg, license: license ?? 'lockfile-only', source: source ?? 'uninstalled' });
  }

  if (opts.mode === 'report') {
    if (errors.length > 0) {
      for (const e of errors) console.error(`pnpm-licenses: ${e}`);
      return 1;
    }
    const lines = [
      `${rows.length} distinct production packages in pnpm-lock.yaml (${inspectedCount} inspected on disk).`,
      '',
      '| Package | Version | License |',
      '| --- | --- | --- |',
      ...rows.map((r) => `| [${r.name}](https://www.npmjs.com/package/${r.name}/v/${r.version}) | ${r.version} | ${r.license} |`),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
    return 0;
  }

  if (errors.length > 0) {
    for (const e of errors) console.error(`pnpm-licenses: ${e}`);
    console.error(`pnpm-licenses: FAIL (${errors.length} problem(s) across ${prodPackages.length} production packages)`);
    return 1;
  }

  const modeNote = installed
    ? `inspected ${inspectedCount}/${prodPackages.length} installed prod packages`
    : `lockfile graph checked (${prodPackages.length} prod packages; install node_modules for full on-disk SPDX scan)`;
  console.log(`pnpm-licenses: ok (${modeNote})`);
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = main(process.argv.slice(2));
  } catch (error) {
    console.error(`pnpm-licenses: ${error.message}`);
    process.exitCode = 2;
  }
}
