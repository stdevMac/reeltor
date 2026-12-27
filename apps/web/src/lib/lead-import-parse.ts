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
 * Keep a leading + and digits only. Requires 8 to 15 digits (E.164 bounds).
 * Never invents a country code.
 */
export function normalizePhoneE164(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hasPlus = trimmed.startsWith('+');
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 8 || digits.length > 15) return null;
  return hasPlus || digits.length >= 10 ? `+${digits}` : `+${digits}`;
}

function parseCsvLine(line: string, delimiter: string): string[] {
  const out: string[] = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        cur += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map((c) => c.trim());
}

function parseCsv(text: string): ParseResult {
  const lines = text
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { contacts: [], skipped: [] };

  // Excel in es-AR and pt-BR exports "CSV" with semicolons.
  const header = lines[0]!;
  const delimiter =
    header.split(';').length > header.split(',').length ? ';' : ',';
  const headers = parseCsvLine(header, delimiter).map(normalizeHeader);
  const phoneIdx = headers.findIndex((h) => PHONE_HEADERS.has(h));
  const nameIdx = headers.findIndex((h) => NAME_HEADERS.has(h));
  const notesIdx = headers.findIndex((h) => NOTES_HEADERS.has(h));

  const contacts: ParsedContact[] = [];
  const skipped: ParseResult['skipped'] = [];
  const seenPhones = new Set<string>();

  for (let i = 1; i < lines.length; i++) {
    const rowNum = i + 1; // 1-indexed including header
    if (contacts.length >= LEAD_IMPORT_MAX) {
      skipped.push({ row: rowNum, reason: 'batch_limit' });
      // Keep counting remaining as batch_limit? Plan expects last skip at row 602
      // for 600 data rows + header. Continue skipping the rest.
      continue;
    }
    const cells = parseCsvLine(lines[i]!, delimiter);
    const phoneRaw = phoneIdx >= 0 ? (cells[phoneIdx] ?? '') : '';
    if (!phoneRaw.trim()) {
      skipped.push({ row: rowNum, reason: 'missing_phone' });
      continue;
    }
    const phoneE164 = normalizePhoneE164(phoneRaw);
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
    if ((line.startsWith(' ') || line.startsWith('\t')) && lines.length > 0) {
      lines[lines.length - 1] += line.slice(1);
    } else {
      lines.push(line);
    }
  }
  return lines;
}

function parseVcard(text: string): ParseResult {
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
      const phoneE164 = normalizePhoneE164(phone);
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
      name = line.slice(line.indexOf(':') + 1);
    } else if (upper.startsWith('TEL') && phone === null) {
      phone = line.slice(line.indexOf(':') + 1);
    } else if (upper.startsWith('NOTE:') || upper.startsWith('NOTE;')) {
      notes = line.slice(line.indexOf(':') + 1);
    }
  }

  return { contacts, skipped };
}

/**
 * Parse a lead import payload. Market-agnostic: no country-code inventing.
 * `mime` may be a filename extension hint or a Content-Type.
 */
export function parseLeadImport(
  text: string,
  mime: string,
): ParseResult {
  const hint = mime.toLowerCase();
  if (
    hint.includes('vcard') ||
    hint.includes('vcf') ||
    /^\s*BEGIN:VCARD/im.test(text)
  ) {
    return parseVcard(text);
  }
  return parseCsv(text);
}
