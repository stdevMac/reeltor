import { describe, expect, it } from 'vitest';
import {
  interviewListingUrlSchema,
  normalizeInterviewListingUrl,
} from './_listing-url';

describe('interviewListingUrlSchema', () => {
  it('accepts a normal Zonaprop https URL', () => {
    const url = 'https://www.zonaprop.com.ar/propiedades/depto-palermo-123.html';
    expect(interviewListingUrlSchema.safeParse(url).success).toBe(true);
  });

  it('accepts empty string and undefined (optional field)', () => {
    expect(interviewListingUrlSchema.safeParse('').success).toBe(true);
    expect(interviewListingUrlSchema.safeParse(undefined).success).toBe(true);
  });

  it('rejects a multi-megabyte paste', () => {
    const huge = `https://example.com/${'a'.repeat(1_000_000)}`;
    expect(interviewListingUrlSchema.safeParse(huge).success).toBe(false);
  });

  it('rejects javascript: and other non-http schemes', () => {
    expect(interviewListingUrlSchema.safeParse('javascript:alert(1)').success).toBe(
      false,
    );
    expect(interviewListingUrlSchema.safeParse('ftp://files.example.com/x').success).toBe(
      false,
    );
    expect(interviewListingUrlSchema.safeParse('data:text/plain,hi').success).toBe(false);
  });

  it('rejects strings longer than 2048 chars even when they look like http URLs', () => {
    const long = `https://www.zonaprop.com.ar/${'x'.repeat(2100)}`;
    expect(long.length).toBeGreaterThan(2048);
    expect(interviewListingUrlSchema.safeParse(long).success).toBe(false);
  });

  it('accepts a scheme-less paste and stores it as https', () => {
    const withWww = interviewListingUrlSchema.safeParse('www.zonaprop.com.ar/x.html');
    expect(withWww.success).toBe(true);
    expect(withWww.success && withWww.data).toBe('https://www.zonaprop.com.ar/x.html');

    const bare = interviewListingUrlSchema.safeParse('zonaprop.com.ar/x.html');
    expect(bare.success).toBe(true);
    expect(bare.success && bare.data).toBe('https://zonaprop.com.ar/x.html');
  });

  it('leaves an explicit scheme intact so the http(s) refine still sees it', () => {
    // The SSRF guardrail depends on this: a "://" check would treat these as
    // scheme-less and prepend https://, smuggling ftp:/javascript:/data: past
    // the refine as an https URL.
    expect(normalizeInterviewListingUrl('ftp://files.example.com/x')).toBe(
      'ftp://files.example.com/x',
    );
    expect(normalizeInterviewListingUrl('javascript:alert(1)')).toBe('javascript:alert(1)');
    expect(normalizeInterviewListingUrl('data:text/plain,hi')).toBe('data:text/plain,hi');
    expect(normalizeInterviewListingUrl('  www.zonaprop.com.ar/x.html  ')).toBe(
      'https://www.zonaprop.com.ar/x.html',
    );
    expect(normalizeInterviewListingUrl('   ')).toBe('');
  });

  it('measures the 2048 cap against the normalized value, not the raw paste', () => {
    const raw = `www.zonaprop.com.ar/${'x'.repeat(2025)}`;
    expect(raw.length).toBeLessThanOrEqual(2048);
    expect(normalizeInterviewListingUrl(raw).length).toBeGreaterThan(2048);
    expect(interviewListingUrlSchema.safeParse(raw).success).toBe(false);
  });

  it('drops invisible format characters a portal or WhatsApp copy drags in', () => {
    // These are not whitespace, so trim() leaves them. One sitting in FRONT of
    // the scheme makes the string look scheme-less, and the prepend then builds
    // `https://<ZWSP>https://…` — a URL that parses, passes .url(), and whose
    // host is literally "https".
    for (const invisible of ['\u200B', '\u2060', '\u00AD', '\u200E', '\uFEFF']) {
      const pasted = `${invisible}https://www.zonaprop.com.ar/x.html`;
      expect(normalizeInterviewListingUrl(pasted), JSON.stringify(invisible)).toBe(
        'https://www.zonaprop.com.ar/x.html',
      );
      const parsed = interviewListingUrlSchema.safeParse(pasted);
      expect(parsed.success, JSON.stringify(invisible)).toBe(true);
      expect(parsed.success && new URL(parsed.data as string).host).toBe(
        'www.zonaprop.com.ar',
      );
    }
  });

  it('rejects a dotless host so a mistyped scheme cannot be stored as a live URL', () => {
    // `https//…` (missing colon) is scheme-less by the rule above, so it becomes
    // `https://https//www.zonaprop.com.ar/x.html`, host "https". The importer's
    // allowlist can never match that host, and it consumes the one-shot import
    // claim anyway, so the agent's paid auto-import is lost with no error.
    for (const bad of [
      'https//www.zonaprop.com.ar/x.html',
      'https://https//www.zonaprop.com.ar/x.html',
      'https://etc/passwd',
    ]) {
      const result = interviewListingUrlSchema.safeParse(bad);
      expect(result.success, bad).toBe(false);
      expect(result.success === false && result.error.issues[0]?.message, bad).toBe(
        'invalid_listing_url',
      );
    }
  });

  it('reports invalid_listing_url so the action can name the offending field', () => {
    for (const bad of ['javascript:alert(1)', 'ftp://files.example.com/x', 'not a url at all']) {
      const result = interviewListingUrlSchema.safeParse(bad);
      expect(result.success, bad).toBe(false);
      expect(result.success === false && result.error.issues[0]?.message, bad).toBe(
        'invalid_listing_url',
      );
    }
  });
});
