import { describe, expect, it } from 'vitest';
import { escapeXml, tag, renderFeedXml } from '../../src/feeds/xml';

describe('escapeXml', () => {
  it('escapes the five predefined entities', () => {
    expect(escapeXml(`a & b < c > d " e ' f`)).toBe(
      'a &amp; b &lt; c &gt; d &quot; e &apos; f',
    );
  });

  it('strips control characters XML 1.0 cannot carry', () => {
    expect(escapeXml('ok\u0000bad\u001Fend')).toBe('okbadend');
  });

  it('keeps tab, newline and non-ASCII intact', () => {
    expect(escapeXml('Buenos Aires\tCaballito\nNandu')).toBe(
      'Buenos Aires\tCaballito\nNandu',
    );
  });
});

describe('tag', () => {
  it('omits the element entirely for null, undefined and empty string', () => {
    expect(tag('Price', null)).toBe('');
    expect(tag('Price', undefined)).toBe('');
    expect(tag('Price', '')).toBe('');
  });

  it('renders numbers and escapes strings', () => {
    expect(tag('Price', 1200)).toBe('<Price>1200</Price>');
    expect(tag('Title', 'Loft & light')).toBe('<Title>Loft &amp; light</Title>');
  });
});

describe('renderFeedXml', () => {
  it('emits a declaration, a root and one element per record', () => {
    const out = renderFeedXml('Properties', 'Property', [
      { Reference_Number: 'a-1', Price: 100 },
      { Reference_Number: 'a-2', Price: null },
    ]);
    expect(out.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
    expect(out).toContain('<Properties>');
    expect(out).toContain('<Reference_Number>a-1</Reference_Number>');
    expect(out).not.toContain('<Price></Price>');
    expect(out.match(/<Property>/g)).toHaveLength(2);
  });

  it('renders array values as repeated child elements', () => {
    const out = renderFeedXml('Properties', 'Property', [
      { Images: { Image: ['https://a/1.jpg', 'https://a/2.jpg'] } },
    ]);
    expect(out).toContain(
      '<Images><Image>https://a/1.jpg</Image><Image>https://a/2.jpg</Image></Images>',
    );
  });
});
