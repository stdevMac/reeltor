// Pattern tables and binary/encoded content decoders for tools/oss-export.
import { inflateSync } from 'node:zlib';

// Default forbidden string rules checked across raw text, paths, base64 blobs,
// and image metadata chunks (PNG tEXt/zTXt/iTXt, WebP, SVG).
// Notice that the patterns use character classes / regexes so this file itself
// does not accidentally trip a naive raw grep outside tools/oss-export/.
export const DEFAULT_FORBIDDEN_RULES = [
  { name: 'saas-domain', re: /tryrealtor\.app/i },
  { name: 'saas-email', re: /info@tryrealtor\.app/i },
  { name: 'agency-domain', re: /opsprint\.ai/i },
  { name: 'cal-booking', re: /cal\.com\/opsprint/i },
  { name: 'aws-account-id', re: /\b303974373080\b/ },
  { name: 'personal-name', re: /Marcos\s+Maceo/i },
  { name: 'local-home-path', re: /\/Users\/maceo\b/i },
  { name: 'founder-photo', re: /founder\.webp/i },
  { name: 'private-org', re: /\bblockvantage\b/i },
];

// Built-in secret detection rules (runs even when gitleaks is not installed).
export const BUILTIN_SECRET_RULES = [
  { name: 'private-key-pem', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: 'aws-access-key', re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { name: 'github-pat', re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { name: 'github-fine-grained-pat', re: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { name: 'openai-key', re: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}\b/ },
  { name: 'openrouter-key', re: /\bsk-or-v1-[0-9a-f]{48,}\b/i },
  { name: 'stripe-live-key', re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/ },
  { name: 'resend-key', re: /\bre_[A-Za-z0-9]{24,}\b/ },
  { name: 'google-api-key', re: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: 'slack-token', re: /\bxox[baprs]-[0-9A-Za-z-]{16,}\b/ },
  { name: 'telegram-bot-token-live', re: /\b[0-9]{8,10}:AA[0-9A-Za-z_-]{33}\b/ },
];

// Secret / env file patterns forbidden in the exported tree (Gate 7).
export const FORBIDDEN_SECRET_FILE_PATTERNS = [
  { name: 'env-file', test: (rel) => {
    const base = rel.split('/').pop().toLowerCase();
    if (base.endsWith('.example') || base.endsWith('.sample') || base.endsWith('.template')) return false;
    return base === '.env' || /^\.env[._-]/.test(base) || base.endsWith('.env') || base === '.envrc' || base.startsWith('.envrc.');
  }},
  { name: 'private-key-file', test: (rel) => /\.(pem|key|p12|pfx|jks)$/i.test(rel) },
  { name: 'envs-dir', test: (rel) => /(^|\/)\.envs\//i.test(rel) },
];

// Banned dependencies and assets (Gate 8).
export const BANNED_DEPENDENCY_NAMES = [
  'ffmpeg-static',
  '@ffmpeg-installer/ffmpeg',
  '@ffprobe-installer/ffprobe',
  '@kapso/whatsapp-cloud-api',
  'stripe',
];

export const BANNED_ASSET_PATTERNS = [
  { name: 'mixkit-audio', re: /\bmixkit\b/i },
];

const PNG_SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/**
 * Extract readable text chunks (tEXt, zTXt, iTXt) from a PNG buffer.
 */
export function extractPngTextChunks(buf) {
  const chunks = [];
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIG)) return chunks;
  let offset = 8;
  while (offset + 12 <= buf.length) {
    const len = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const dataStart = offset + 8;
    const dataEnd = dataStart + len;
    if (dataEnd + 4 > buf.length) break;
    const data = buf.subarray(dataStart, dataEnd);
    if (type === 'tEXt') {
      chunks.push({ kind: 'png-tEXt', text: data.toString('latin1') });
    } else if (type === 'zTXt') {
      const nul = data.indexOf(0);
      if (nul !== -1 && nul + 2 <= data.length) {
        const keyword = data.subarray(0, nul).toString('latin1');
        try {
          const inflated = inflateSync(data.subarray(nul + 2), { maxOutputLength: 4 * 1024 * 1024 });
          chunks.push({ kind: 'png-zTXt', text: `${keyword}\n${inflated.toString('utf8')}` });
        } catch {
          chunks.push({ kind: 'png-zTXt-raw', text: keyword });
        }
      }
    } else if (type === 'iTXt') {
      const nul = data.indexOf(0);
      if (nul !== -1 && nul + 3 <= data.length) {
        const keyword = data.subarray(0, nul).toString('latin1');
        const compFlag = data[nul + 1];
        // skip compression method, language tag NUL, translated keyword NUL
        let p = nul + 3;
        const langEnd = data.indexOf(0, p);
        if (langEnd !== -1) {
          const transEnd = data.indexOf(0, langEnd + 1);
          if (transEnd !== -1) {
            const payload = data.subarray(transEnd + 1);
            if (compFlag === 1) {
              try {
                const inflated = inflateSync(payload, { maxOutputLength: 4 * 1024 * 1024 });
                chunks.push({ kind: 'png-iTXt', text: `${keyword}\n${inflated.toString('utf8')}` });
              } catch {
                chunks.push({ kind: 'png-iTXt-raw', text: keyword });
              }
            } else {
              chunks.push({ kind: 'png-iTXt', text: `${keyword}\n${payload.toString('utf8')}` });
            }
          }
        }
      }
    }
    offset = dataEnd + 4;
  }
  return chunks;
}

/**
 * Extract EXIF / XMP / text metadata chunks from a WebP RIFF container.
 */
export function extractWebpTextChunks(buf) {
  const chunks = [];
  if (buf.length < 12) return chunks;
  if (buf.subarray(0, 4).toString('ascii') !== 'RIFF') return chunks;
  if (buf.subarray(8, 12).toString('ascii') !== 'WEBP') return chunks;
  let offset = 12;
  while (offset + 8 <= buf.length) {
    const fourcc = buf.subarray(offset, offset + 4).toString('ascii');
    const size = buf.readUInt32LE(offset + 4);
    const dataStart = offset + 8;
    const dataEnd = Math.min(dataStart + size, buf.length);
    if (fourcc === 'EXIF' || fourcc === 'XMP ') {
      chunks.push({ kind: `webp-${fourcc.trim()}`, text: buf.subarray(dataStart, dataEnd).toString('latin1') });
    }
    offset = dataStart + size + (size % 2);
  }
  return chunks;
}

/**
 * Find base64-encoded substrings (length >= 16) in text and return decoded
 * printable UTF-8 views for Gate 3.
 */
export function extractBase64Views(text) {
  const views = [];
  const re = /[A-Za-z0-9+/_-]{16,}={0,2}/g;
  const lines = text.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    let match;
    while ((match = re.exec(line)) !== null) {
      const token = match[0];
      // Skip obvious hex hashes or paths with slashes that aren't base64
      if (/^[0-9a-f]{32,}$/i.test(token)) continue;
      if (token.length > 4096) continue;
      const standard = token.replace(/-/g, '+').replace(/_/g, '/');
      const padded = standard.length % 4 === 0 ? standard : standard + '='.repeat(4 - (standard.length % 4));
      let decoded;
      try {
        decoded = Buffer.from(padded, 'base64');
      } catch {
        continue;
      }
      if (decoded.length < 6) continue;
      // Keep only buffers that decode predominantly to printable UTF-8/ASCII text.
      let printable = 0;
      for (let b = 0; b < decoded.length; b += 1) {
        const c = decoded[b];
        if ((c >= 0x20 && c <= 0x7e) || c === 0x09 || c === 0x0a || c === 0x0d) printable += 1;
      }
      if (printable / decoded.length >= 0.85) {
        views.push({ line: i + 1, text: decoded.toString('utf8') });
      }
    }
  }
  return views;
}
