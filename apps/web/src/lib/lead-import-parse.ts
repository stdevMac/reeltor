import type { MarketCode } from '@reeltor/listings';
import { normalizePhoneE164 } from './normalize-phone';

/** Max contacts accepted from one upload. Beyond this, rows are skipped. */
export const LEAD_IMPORT_MAX = 500;

export interface ParsedContact {
  phoneE164: string;
  name: string | null;
  notes: string | null;
}

export type SkipReason =
  | 'missing_phone'
  | 'invalid_phone'
  | 'batch_limit'
  | 'duplicate_in_file';

export interface ParseResult {
  contacts: ParsedContact[];
  skipped: Array<{ row: number; reason: SkipReason }>;
}

const PHONE_HEADERS = new Set([
  'phone',
  'telefono',
  'telefone',
  'celular',
  'whatsapp',
  'movil',
  'móvil',
  'mobile',
  'tel',
]);
const NAME_HEADERS = new Set([
  'name',
  'nombre',
  'nome',
  'contacto',
  'contact',
  'fn',
  'full name',
  'fullname',
]);
const NOTES_HEADERS = new Set([
  'notes',
  'notas',
  'observacoes',
  'observações',
  'comentarios',
  'comentários',
  'comment',
  'comments',
  'note',
]);

function normalizeHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim()
    .toLowerCase();
}

/**
 * A number without "+" is read as local to the agent's market first. A long one
 * that is not local already carries some other country's code.
 */
function importedPhoneE164(raw: string, market: MarketCode): string | null {
  // Excel turned the number into 5.49E+12; the digits are gone.
  if (/\dE\+?\d+$/i.test(raw.trim())) return null;
  const local = normalizePhoneE164(raw, market);
  if (local) return local;
  const digits = raw.replace(/\D/g, '');
  return digits.length >= 11 ? normalizePhoneE164(`+${digits}`) : null;
}

/** Excel on Windows saves "CSV" in Windows-1252, not UTF-8. */
export function decodeImportFile(bytes: ArrayBuffer): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

/** Split CSV text into rows of cells. Quoted cells may hold line breaks. */
function parseCsvRows(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQuotes = false;
  const endRow = () => {
    row.push(cur.trim());
    if (row.some(Boolean)) rows.push(row);
    row = [];
    cur = '';
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch !== '"') cur += ch;
      else if (text[i + 1] === '"') {
        cur += '"';
        i++;
      } else inQuotes = false;
    } else if (ch === '"' && cur.trim() === '') {
      // Only at the start of a cell: a stray 5" mid-cell must not swallow rows.
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(cur.trim());
      cur = '';
    } else if (ch === '\n') {
      endRow();
    } else {
      cur += ch;
    }
  }
  endRow();
  return rows;
}

function parseCsv(raw: string, market: MarketCode): ParseResult {
  const text = raw
    .replace(/^\uFEFF/, '')
    .replace(/\r\n?/g, '\n')
    .trimStart();
  // Excel in es-AR and pt-BR exports "CSV" with semicolons.
  const headerLine = text.split('\n', 1)[0]!;
  const delimiter =
    headerLine.split(';').length > headerLine.split(',').length ? ';' : ',';
  const rows = parseCsvRows(text, delimiter);
  if (rows.length === 0) return { contacts: [], skipped: [] };
  const headers = rows[0]!.map(normalizeHeader);
  const phoneIdx = headers.findIndex((h) => PHONE_HEADERS.has(h));
  const nameIdx = headers.findIndex((h) => NAME_HEADERS.has(h));
  const notesIdx = headers.findIndex((h) => NOTES_HEADERS.has(h));

  const contacts: ParsedContact[] = [];
  const skipped: ParseResult['skipped'] = [];
  const seenPhones = new Set<string>();

  for (let i = 1; i < rows.length; i++) {
    const rowNum = i + 1; // 1-indexed including header
    if (contacts.length >= LEAD_IMPORT_MAX) {
      skipped.push({ row: rowNum, reason: 'batch_limit' });
      // Keep counting remaining as batch_limit? Plan expects last skip at row 602
      // for 600 data rows + header. Continue skipping the rest.
      continue;
    }
    const cells = rows[i]!;
    const phoneRaw = phoneIdx >= 0 ? (cells[phoneIdx] ?? '') : '';
    if (!phoneRaw.trim()) {
      skipped.push({ row: rowNum, reason: 'missing_phone' });
      continue;
    }
    const phoneE164 = importedPhoneE164(phoneRaw, market);
    if (!phoneE164) {
      skipped.push({ row: rowNum, reason: 'invalid_phone' });
      continue;
    }
    if (seenPhones.has(phoneE164)) {
      skipped.push({ row: rowNum, reason: 'duplicate_in_file' });
      continue;
    }
    seenPhones.add(phoneE164);
    const name =
      nameIdx >= 0 ? (cells[nameIdx] ?? '').trim() || null : null;
    const notes =
      notesIdx >= 0 ? (cells[notesIdx] ?? '').trim() || null : null;
    contacts.push({ phoneE164, name, notes });
  }

  return { contacts, skipped };
}

/** Unfold vCard continuation lines (leading space/tab continues previous). */
function unfoldVcard(text: string): string[] {
  const raw = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
  const lines: string[] = [];
  for (const line of raw) {
    if (
      // Quoted-printable wraps with a trailing "=". Base64 photos also end in
      // "=", so only a line that says it is quoted-printable goes on.
      /^[^:]*ENCODING=QUOTED-PRINTABLE[^:]*:.*=$/i.test(lines.at(-1) ?? '')
    ) {
      lines[lines.length - 1] = lines[lines.length - 1]!.slice(0, -1) + line;
    } else if ((line.startsWith(' ') || line.startsWith('\t')) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  }
  return lines;
}

/** Property value with vCard 3 escapes and Android's quoted-printable undone. */
function vcardValue(line: string): string {
  const colon = line.indexOf(':');
  const value = line.slice(colon + 1);
  if (/ENCODING=QUOTED-PRINTABLE/i.test(line.slice(0, colon))) {
    try {
      return decodeURIComponent(
        value.replace(/%/g, '%25').replace(/=([0-9A-F]{2})/gi, '%$1'),
      );
    } catch {
      return value;
    }
  }
  return value.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1');
}

function parseVcard(text: string, market: MarketCode): ParseResult {
  const lines = unfoldVcard(text);
  const contacts: ParsedContact[] = [];
  const skipped: ParseResult['skipped'] = [];
  const seenPhones = new Set<string>();

  let name: string | null = null;
  let phone: string | null = null;
  let notes: string | null = null;
  let cardIndex = 0;

  const flush = () => {
    cardIndex += 1;
    if (contacts.length >= LEAD_IMPORT_MAX) {
      skipped.push({ row: cardIndex, reason: 'batch_limit' });
      name = null;
      phone = null;
      notes = null;
      return;
    }
    if (!phone) {
      skipped.push({ row: cardIndex, reason: 'missing_phone' });
    } else {
      const phoneE164 = importedPhoneE164(phone, market);
      if (!phoneE164) {
        skipped.push({ row: cardIndex, reason: 'invalid_phone' });
      } else if (seenPhones.has(phoneE164)) {
        skipped.push({ row: cardIndex, reason: 'duplicate_in_file' });
      } else {
        seenPhones.add(phoneE164);
        contacts.push({
          phoneE164,
          name: name?.trim() || null,
          notes: notes?.trim() || null,
        });
      }
    }
    name = null;
    phone = null;
    notes = null;
  };

  for (const rawLine of lines) {
    // Apple Contacts prefixes grouped properties: "item1.TEL;type=pref:...".
    const line = rawLine.replace(/^[A-Za-z0-9-]+\.(?=[A-Za-z])/, '');
    const upper = line.toUpperCase();
    if (upper === 'BEGIN:VCARD') {
      name = null;
      phone = null;
      notes = null;
      continue;
    }
    if (upper === 'END:VCARD') {
      flush();
      continue;
    }
    if (upper.startsWith('FN:') || upper.startsWith('FN;')) {
      name = vcardValue(line);
    } else if (upper.startsWith('TEL') && phone === null) {
      phone = line.slice(line.indexOf(':') + 1);
    } else if (upper.startsWith('NOTE:') || upper.startsWith('NOTE;')) {
      notes = vcardValue(line);
    }
  }

  return { contacts, skipped };
}

/**
 * Parse a lead import payload; `market` is where numbers without a country code
 * are read.
 * `mime` may be a filename extension hint or a Content-Type.
 */
export function parseLeadImport(
  text: string,
  mime: string,
  market: MarketCode,
): ParseResult {
  const hint = mime.toLowerCase();
  if (
    hint.includes('vcard') ||
    hint.includes('vcf') ||
    /^\s*BEGIN:VCARD/im.test(text)
  ) {
    return parseVcard(text, market);
  }
  return parseCsv(text, market);
}
