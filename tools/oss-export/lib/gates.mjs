#!/usr/bin/env node
// Pre-publish cleanroom gate runner (Gates 1-9) for tools/oss-export/export.sh.
// Gate 10 (fresh single orphan commit with clean author and zero legacy history)
// is enforced by export.sh after these gates pass.

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  BANNED_ASSET_PATTERNS,
  BANNED_DEPENDENCY_NAMES,
  BUILTIN_SECRET_RULES,
  DEFAULT_FORBIDDEN_RULES,
  extractBase64Views,
  extractPngTextChunks,
  extractWebpTextChunks,
  FORBIDDEN_SECRET_FILE_PATTERNS,
} from './patterns.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CANONICAL_APACHE_PATH = path.join(HERE, 'apache-2.0.txt');
// Surgical exemption: allow only https://tryrealtor.app and https://demo.tryrealtor.app
// links in README.md while keeping emails, other subdomains, and all other files blocked.
const README_ALLOWED_PUBLIC_URL_RE = /https:\/\/(?:demo\.)?tryrealtor\.app(?:\/[^\s)"'<>]*)?/gi;

function walkTree(rootDir) {
  const files = [];
  function visit(rel) {
    const abs = rel ? path.join(rootDir, rel) : rootDir;
    const entries = readdirSync(abs, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1));
    for (const entry of entries) {
      if (entry.name === '.git') continue;
      const childRel = rel ? `${rel}/${entry.name}` : entry.name;
      const childAbs = path.join(rootDir, childRel);
      const st = lstatSync(childAbs);
      if (st.isDirectory()) {
        visit(childRel);
      } else {
        files.push({ rel: childRel, abs: childAbs, size: st.size, isSymlink: st.isSymbolicLink() });
      }
    }
  }
  visit('');
  return files;
}

function isLikelyText(buf) {
  const len = Math.min(buf.length, 8192);
  for (let i = 0; i < len; i += 1) {
    if (buf[i] === 0) return false;
  }
  return true;
}

function loadExtraForbiddenRules(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  const rules = [];
  const lines = readFileSync(filePath, 'utf8').split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i].trim();
    if (!raw || raw.startsWith('#')) continue;
    if (raw.startsWith('re:')) {
      rules.push({ name: `custom-re:${i + 1}`, re: new RegExp(raw.slice(3)) });
    } else if (raw.startsWith('rei:')) {
      rules.push({ name: `custom-rei:${i + 1}`, re: new RegExp(raw.slice(4), 'i') });
    } else {
      const lit = raw.startsWith('lit:') ? raw.slice(4) : raw;
      const flags = raw.startsWith('lit:') ? '' : 'i';
      const esc = lit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      rules.push({ name: `custom-lit:${i + 1}`, re: new RegExp(esc, flags) });
    }
  }
  return rules;
}

function isScannerMetaPath(rel) {
  return (
    rel === 'scripts/check-hardcoded-domain.sh' ||
    rel.startsWith('tools/oss-export/') ||
    rel === 'pnpm-lock.yaml'
  );
}

// Gate 1: Secret scan (gitleaks if available + built-in regex scanner)
function runGate1Secrets(rootDir, files) {
  const hits = [];
  let scannerUsed = 'builtin-regex';

  // Run gitleaks if installed on PATH or GITLEAKS_BIN
  const gitleaksBin = process.env.GITLEAKS_BIN || 'gitleaks';
  try {
    execFileSync(gitleaksBin, ['version'], { stdio: 'ignore' });
    scannerUsed = 'gitleaks+builtin-regex';
    try {
      execFileSync(gitleaksBin, ['detect', '--no-git', '--source', rootDir, '--no-banner', '--redact'], {
        stdio: 'pipe',
      });
    } catch (err) {
      const stderr = String(err.stderr || err.stdout || 'gitleaks reported secret findings');
      hits.push(`gitleaks: ${stderr.trim().split('\n').slice(0, 8).join(' | ')}`);
    }
  } catch {
    // gitleaks not installed; built-in scanner still enforces secret rules below
  }

  for (const f of files) {
    if (f.isSymlink || f.size > 5 * 1024 * 1024) continue;
    if (f.rel.startsWith('tools/oss-export/')) continue;
    const buf = readFileSync(f.abs);
    if (!isLikelyText(buf)) continue;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const rule of BUILTIN_SECRET_RULES) {
        if (rule.re.test(line)) {
          hits.push(`${f.rel}:${i + 1} [${rule.name}]`);
        }
      }
    }
  }

  return { id: '1-secrets', ok: hits.length === 0, detail: scannerUsed, hits };
}

// Gate 2: Forbidden strings across raw text files, filenames, author & commit message
function runGate2ForbiddenRaw(files, rules, { author, message }) {
  const hits = [];
  for (const rule of rules) {
    if (author && rule.re.test(author)) hits.push(`<commit-author> [${rule.name}]`);
    if (message && rule.re.test(message)) hits.push(`<commit-message> [${rule.name}]`);
  }

  for (const f of files) {
    for (const rule of rules) {
      if (rule.re.test(f.rel)) {
        hits.push(`${f.rel}:path [${rule.name}]`);
      }
    }
    if (f.isSymlink || isScannerMetaPath(f.rel) || f.size > 5 * 1024 * 1024) continue;
    const buf = readFileSync(f.abs);
    if (!isLikelyText(buf)) continue;
    const lines = buf.toString('utf8').split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      for (const rule of rules) {
        const haystack =
          f.rel === 'README.md' && rule.name === 'saas-domain'
            ? line.replace(README_ALLOWED_PUBLIC_URL_RE, '')
            : line;
        if (rule.re.test(haystack)) {
          hits.push(`${f.rel}:${i + 1} [${rule.name}]`);
        }
      }
    }
  }
  return { id: '2-forbidden-raw', ok: hits.length === 0, hits };
}

// Gate 3: Forbidden strings inside base64-encoded blobs
function runGate3ForbiddenBase64(files, rules) {
  const hits = [];
  for (const f of files) {
    if (f.isSymlink || isScannerMetaPath(f.rel) || f.size > 5 * 1024 * 1024) continue;
    const buf = readFileSync(f.abs);
    if (!isLikelyText(buf)) continue;
    const text = buf.toString('utf8');
    const views = extractBase64Views(text);
    for (const view of views) {
      for (const rule of rules) {
        if (rule.re.test(view.text)) {
          hits.push(`${f.rel}:base64:${view.line} [${rule.name}]`);
        }
      }
    }
  }
  return { id: '3-forbidden-base64', ok: hits.length === 0, hits };
}

// Gate 4: Forbidden metadata/text chunks inside PNG/WebP/SVG files
function runGate4ImageMetadata(files, rules) {
  const hits = [];
  for (const f of files) {
    if (f.isSymlink) continue;
    const lower = f.rel.toLowerCase();
    if (!lower.endsWith('.png') && !lower.endsWith('.webp') && !lower.endsWith('.svg')) continue;
    const buf = readFileSync(f.abs);
    let views = [];
    if (lower.endsWith('.png')) {
      views = extractPngTextChunks(buf);
    } else if (lower.endsWith('.webp')) {
      views = extractWebpTextChunks(buf);
    } else if (lower.endsWith('.svg')) {
      views = [{ kind: 'svg-xml', text: buf.toString('utf8') }];
    }
    for (const v of views) {
      for (const rule of rules) {
        if (rule.re.test(v.text)) {
          hits.push(`${f.rel}:${v.kind} [${rule.name}]`);
        }
      }
    }
  }
  return { id: '4-image-metadata', ok: hits.length === 0, hits };
}

// Gate 5: Max file size gate (<= maxFileMb MB per file)
function runGate5MaxFileSize(files, maxFileMb) {
  const maxBytes = Math.floor(maxFileMb * 1024 * 1024);
  const hits = [];
  for (const f of files) {
    if (f.isSymlink) continue;
    if (f.size > maxBytes) {
      const mb = (f.size / (1024 * 1024)).toFixed(2);
      hits.push(`${f.rel}: ${mb} MB > ${maxFileMb} MB limit`);
    }
  }
  return { id: '5-max-file-size', ok: hits.length === 0, hits };
}

// Gate 6: Canonical Apache-2.0 LICENSE & required legal files
function runGate6LegalFiles(rootDir) {
  const hits = [];
  const required = [
    'LICENSE',
    'NOTICE',
    'TRADEMARKS.md',
    'LICENSES/LGPL-3.0.txt',
    'LICENSES/GPL-3.0.txt',
  ];
  for (const rel of required) {
    const abs = path.join(rootDir, rel);
    if (!existsSync(abs) || statSync(abs).size === 0) {
      hits.push(`missing or empty required legal file: ${rel}`);
    }
  }
  const licensePath = path.join(rootDir, 'LICENSE');
  if (existsSync(licensePath) && existsSync(CANONICAL_APACHE_PATH)) {
    const actualSha = createHash('sha256').update(readFileSync(licensePath)).digest('hex');
    const expectedSha = createHash('sha256').update(readFileSync(CANONICAL_APACHE_PATH)).digest('hex');
    if (actualSha !== expectedSha) {
      hits.push(`LICENSE is not byte-identical to canonical Apache-2.0 (${actualSha} != ${expectedSha})`);
    }
  }
  return { id: '6-legal-files', ok: hits.length === 0, hits };
}

// Gate 7: Zero committed .env / .env.local / *.pem / *.key secret files (.env.example allowed)
function runGate7SecretFiles(files) {
  const hits = [];
  for (const f of files) {
    for (const rule of FORBIDDEN_SECRET_FILE_PATTERNS) {
      if (rule.test(f.rel)) {
        hits.push(`${f.rel} [${rule.name}]`);
      }
    }
  }
  return { id: '7-no-secret-files', ok: hits.length === 0, hits };
}

// Gate 8: Zero Mixkit / scraped commercial portal fixtures / banned npm deps
function runGate8CleanDepsAndAssets(rootDir, files) {
  const hits = [];
  for (const f of files) {
    if (f.isSymlink) continue;
    const base = path.basename(f.rel);
    if (base === 'package.json') {
      try {
        const pkg = JSON.parse(readFileSync(f.abs, 'utf8'));
        const allDeps = { ...(pkg.dependencies || {}), ...(pkg.optionalDependencies || {}) };
        for (const banned of BANNED_DEPENDENCY_NAMES) {
          if (Object.prototype.hasOwnProperty.call(allDeps, banned)) {
            hits.push(`${f.rel}: banned dependency "${banned}"`);
          }
        }
      } catch {
        // ignore unparseable test fixture json
      }
    }
    if (f.rel.includes('scrapers/fixtures/') && f.rel.endsWith('.html') && f.size > 100 * 1024) {
      hits.push(`${f.rel}: oversized HTML fixture (${Math.round(f.size / 1024)} KB) looks like a scraped commercial portal page`);
    }
    if ((f.rel.startsWith('packages/') || f.rel.startsWith('apps/')) && f.size < 2 * 1024 * 1024) {
      const buf = readFileSync(f.abs);
      if (isLikelyText(buf)) {
        const text = buf.toString('utf8');
        for (const pat of BANNED_ASSET_PATTERNS) {
          if (pat.re.test(text)) {
            hits.push(`${f.rel} [${pat.name}]`);
          }
        }
      }
    }
  }
  return { id: '8-clean-deps-assets', ok: hits.length === 0, hits };
}

// Gate 9: Internal markdown link verification across README.md and docs/**/*.md
function runGate9MarkdownLinks(rootDir, files) {
  const hits = [];
  const mdFiles = files.filter((f) => !f.isSymlink && (f.rel === 'README.md' || (f.rel.startsWith('docs/') && f.rel.endsWith('.md'))));
  const linkRe = /!?\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g;

  for (const f of mdFiles) {
    const raw = readFileSync(f.abs, 'utf8');
    // Strip fenced code blocks before checking links
    const lines = raw.split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      // Strip inline code spans
      const cleaned = line.replace(/`[^`]*`/g, '');
      let m;
      while ((m = linkRe.exec(cleaned)) !== null) {
        const target = m[1].trim();
        if (!target || target.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//')) {
          continue;
        }
        const noFrag = target.split('#')[0].split('?')[0];
        if (!noFrag) continue;
        // Wave 5 populates docs/screenshots/*.webp; allow those explicit placeholder paths
        // only if noted, OR require target to exist in exported tree.
        const resolved = noFrag.startsWith('/')
          ? path.resolve(rootDir, noFrag.slice(1))
          : path.resolve(path.dirname(f.abs), noFrag);
        const relToRoot = path.relative(rootDir, resolved);
        if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
          hits.push(`${f.rel}:${i + 1}: link leaves repo root (${target})`);
          continue;
        }
        if (!existsSync(resolved)) {
          hits.push(`${f.rel}:${i + 1}: broken internal link (${target})`);
        }
      }
    }
  }
  return { id: '9-markdown-links', ok: hits.length === 0, hits };
}

function parseArgs(argv) {
  const opts = {
    root: '',
    reportDir: '',
    maxFileMb: 10,
    author: 'Realtor Release Bot <release@localhost>',
    message: 'Initial public release',
    forbiddenFile: '',
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--root') opts.root = path.resolve(argv[++i]);
    else if (a === '--report-dir') opts.reportDir = path.resolve(argv[++i]);
    else if (a === '--max-file-mb') opts.maxFileMb = Number(argv[++i]);
    else if (a === '--author') opts.author = argv[++i];
    else if (a === '--message') opts.message = argv[++i];
    else if (a === '--forbidden') opts.forbiddenFile = path.resolve(argv[++i]);
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!opts.root) throw new Error('--root is required');
  return opts;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const files = walkTree(opts.root);
  const rules = [...DEFAULT_FORBIDDEN_RULES, ...loadExtraForbiddenRules(opts.forbiddenFile)];

  const results = [
    runGate1Secrets(opts.root, files),
    runGate2ForbiddenRaw(files, rules, { author: opts.author, message: opts.message }),
    runGate3ForbiddenBase64(files, rules),
    runGate4ImageMetadata(files, rules),
    runGate5MaxFileSize(files, opts.maxFileMb),
    runGate6LegalFiles(opts.root),
    runGate7SecretFiles(files),
    runGate8CleanDepsAndAssets(opts.root, files),
    runGate9MarkdownLinks(opts.root, files),
  ];

  const totalBytes = files.reduce((acc, f) => acc + (f.isSymlink ? 0 : f.size), 0);
  const failed = results.filter((r) => !r.ok);

  for (const r of results) {
    const status = r.ok ? 'PASS' : 'FAIL';
    const extra = r.detail ? ` (${r.detail})` : '';
    console.log(`  [${status}] gate ${r.id}${extra}${r.ok ? '' : ` — ${r.hits.length} finding(s)`}`);
    for (const hit of r.hits.slice(0, 20)) {
      console.error(`         - ${hit}`);
    }
    if (r.hits.length > 20) {
      console.error(`         ... and ${r.hits.length - 20} more (see gates.json)`);
    }
  }

  if (opts.reportDir) {
    mkdirSync(opts.reportDir, { recursive: true });
    writeFileSync(
      path.join(opts.reportDir, 'gates.json'),
      `${JSON.stringify({ fileCount: files.length, totalBytes, results }, null, 2)}\n`,
      'utf8',
    );
  }

  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

try {
  main();
} catch (err) {
  console.error(`oss-export gates error: ${err.message}`);
  process.exitCode = 2;
}
