/**
 * Minimal XML writer shared by every XML portal mapper. Deliberately not a
 * dependency: portal feeds are flat element trees, and hand-rolling keeps the
 * escaping rules auditable in one short file.
 */

/**
 * XML 1.0 forbids most C0 controls outright (tab/LF/CR are the exceptions),
 * plus U+FFFE and U+FFFF. One of them makes the whole feed unparseable.
 */
const ILLEGAL_XML_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function escapeXml(value: string): string {
  return value
    .replace(ILLEGAL_XML_CHARS, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

type XmlValue = string | number | null | undefined;

/** Renders one element, or nothing at all when the value is absent or blank. */
export function tag(name: string, value: XmlValue): string {
  if (value === null || value === undefined) return '';
  const text = typeof value === 'number' ? String(value) : value;
  if (text.length === 0) return '';
  return `<${name}>${escapeXml(text)}</${name}>`;
}

function renderValue(name: string, value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) {
    return value.map((v) => renderValue(name, v)).join('');
  }
  if (typeof value === 'object') {
    const inner = Object.entries(value as Record<string, unknown>)
      .map(([k, v]) => renderValue(k, v))
      .join('');
    return inner.length > 0 ? `<${name}>${inner}</${name}>` : '';
  }
  return tag(name, value as XmlValue);
}

export function renderFeedXml(
  rootName: string,
  itemName: string,
  records: Array<Record<string, unknown>>,
  rootChildren = '',
): string {
  const items = records
    .map(
      (record) =>
        `<${itemName}>${Object.entries(record)
          .map(([k, v]) => renderValue(k, v))
          .join('')}</${itemName}>`,
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8"?><${rootName}>${rootChildren}${items}</${rootName}>`;
}
