import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { Inmuebles24Scraper } from '../../src/scrapers/inmuebles24-scraper';

const scraper = new Inmuebles24Scraper();

const FIXTURE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'inmuebles24.html'),
  'utf8',
);

describe('Inmuebles24Scraper', () => {
  it('canHandle matches inmuebles24 URLs', () => {
    expect(scraper.canHandle('https://www.inmuebles24.com/departamento-en-venta-en-polanco-123.html')).toBe(true);
    expect(scraper.canHandle('https://inmuebles24.com/propiedad/456.html')).toBe(true);
    expect(scraper.canHandle('https://casa.inmuebles24.com/departamento/789')).toBe(true);
    expect(scraper.canHandle('https://www.zonaprop.com.ar/propiedades/123.html')).toBe(false);
    expect(scraper.canHandle('https://www.argenprop.com/123')).toBe(false);
    expect(scraper.canHandle('invalid-url')).toBe(false);
  });

  it('parses core listing fields from the synthetic fixture', () => {
    const result = Inmuebles24Scraper.parseHtml(FIXTURE);
    expect(result.source).toBe('inmuebles24');
    expect(result.title).toContain('Demo District');
    expect(result.address).toBe('123 Maple St');
    expect(result.neighborhood).toBe('Demo District');
    expect(result.propertyType).toBe('apartment');
    expect(result.beds).toBe(3);
    expect(result.baths).toBe(3);
    expect(result.m2).toBe(225);
  });

  it('extracts price in MXN from the JSON price object', () => {
    const result = Inmuebles24Scraper.parseHtml(FIXTURE);
    expect(result.currency).toBe('MXN');
    // amount 26500000 (whole MXN) → 2650000000 cents
    expect(result.priceCents).toBe(2650000000);
  });

  it('extracts the operation type (venta → sale)', () => {
    const result = Inmuebles24Scraper.parseHtml(FIXTURE);
    expect(result.operationType).toBe('sale');
  });

  it('maps renta → rent', () => {
    const r = Inmuebles24Scraper.parseHtml(
      FIXTURE.replace('"name":"venta"', '"name":"renta"'),
    );
    expect(r.operationType).toBe('rent');
  });

  it('extracts the deduped main gallery (one size per photo, no UI assets)', () => {
    const result = Inmuebles24Scraper.parseHtml(FIXTURE);
    expect(result.photos.length).toBeGreaterThanOrEqual(1);
    // The real fixture serves ~16 gallery photos at 6-7 sizes each (~116 raw
    // URLs); the parser must dedupe to one URL per photo, so the count stays
    // small rather than ballooning into size-variants.
    expect(result.photos.length).toBeLessThan(40);
    // No duplicate photo ids across sizes.
    const ids = result.photos.map((u) => u.match(/\/(\d+)\.jpg$/i)?.[1]);
    expect(new Set(ids).size).toBe(result.photos.length);
    for (const p of result.photos) {
      expect(/naventcdn\.com|inmuebles24\.com/.test(p)).toBe(true);
      // Real listing photos live under /avisos/; UI chrome (premium badges,
      // agency logos, map tiles) must never leak into the gallery.
      expect(p).toContain('/avisos/');
      expect(p).not.toMatch(/\/ficha\/|\/empresas\/|anunciante-premium/);
    }
  });

  it('prefers the posting-id gallery over a larger similar-listings carousel', () => {
    // The main gallery (prefix contains the posting id) has 2 photos; a
    // "similar listings" carousel under a different prefix has 3. Without the
    // self-id tie-break the carousel would win by count.
    const html = `${REALTY_LD}
      <script>{"postingId":"55512345","operationType":{"name":"venta"}}</script>
      <img src="https://img.naventcdn.com/avisos/9/99/55512345/1200x1200/100.jpg" />
      <img src="https://img.naventcdn.com/avisos/9/99/55512345/1200x1200/101.jpg" />
      <img src="https://img.naventcdn.com/avisos/1/11/88899999/1200x1200/200.jpg" />
      <img src="https://img.naventcdn.com/avisos/1/11/88899999/1200x1200/201.jpg" />
      <img src="https://img.naventcdn.com/avisos/1/11/88899999/1200x1200/202.jpg" />`;
    const result = Inmuebles24Scraper.parseHtml(html);
    expect(result.photos).toHaveLength(2);
    for (const p of result.photos) {
      expect(p).toContain('/55512345/');
      expect(p).not.toContain('/88899999/');
    }
  });

  it('falls back to the largest group when no posting id is present', () => {
    // No postingId key → selfId undefined → largest group wins (3 > 2).
    const html = `${REALTY_LD}
      <img src="https://img.naventcdn.com/avisos/9/99/11111111/1200x1200/100.jpg" />
      <img src="https://img.naventcdn.com/avisos/9/99/11111111/1200x1200/101.jpg" />
      <img src="https://img.naventcdn.com/avisos/1/11/22222222/1200x1200/200.jpg" />
      <img src="https://img.naventcdn.com/avisos/1/11/22222222/1200x1200/201.jpg" />
      <img src="https://img.naventcdn.com/avisos/1/11/22222222/1200x1200/202.jpg" />`;
    const result = Inmuebles24Scraper.parseHtml(html);
    expect(result.photos).toHaveLength(3);
    for (const p of result.photos) expect(p).toContain('/22222222/');
  });

  it('extracts description from JSON-LD', () => {
    const result = Inmuebles24Scraper.parseHtml(FIXTURE);
    expect(result.descriptionLong).toMatch(/Demo Realty/);
    expect(result.descriptionLong).toMatch(/Demo District/);
  });

  it('extracts disposition (rooms count)', () => {
    const result = Inmuebles24Scraper.parseHtml(FIXTURE);
    expect(result.disposition).toContain('3');
  });

  // A minimal LD-JSON realty block so parseFromJson succeeds (it otherwise
  // returns null when there's no realty and no CDN photos, never reaching the
  // price extractor).
  const REALTY_LD = `<script type="application/ld+json">{"@type":"Apartment","name":"Test"}</script>`;

  it('keeps a decimal amount when parsing the JSON price', () => {
    const html = `${REALTY_LD}<script>{"isoCode":"USD","currencyId":"10","currency":"MN","amount":250000.50,"formattedAmount":"250,000.50"}</script>`;
    const l = Inmuebles24Scraper.parseHtml(html);
    expect(l.currency).toBe('USD');
    expect(l.priceCents).toBe(25_000_050); // 250000.50 * 100
  });

  it('does not pull an amount from a different JSON object than isoCode', () => {
    // The isoCode object has no amount; a SEPARATE later object does. The
    // `[^}]*?` matcher must stop at the `}` and refuse the cross-object amount.
    const html = `${REALTY_LD}<script>{"isoCode":"MXN","currency":"MN"},{"amount":99999,"formattedAmount":"99,999"}</script>`;
    const l = Inmuebles24Scraper.parseHtml(html);
    expect(l.priceCents).toBeUndefined();
  });

  it('handles pages without JSON-LD by falling back to DOM parse', () => {
    const domOnly = `<!DOCTYPE html><html><body>
      <h1>Avenida Reforma 222, Juárez</h1>
      <div class="price-value">$ 3,800,000 MXN</div>
      <ul class="section-icon-features">
        <li>3 recámaras</li>
        <li>2 baños</li>
        <li>120 m² tot.</li>
      </ul>
      <div>Mantenimiento $ 6,200</div>
      <img data-src="https://img.naventcdn.com/avisos/1/2/1200x1200/99999.jpg" />
      <!-- A second SIZE of the same photo id (must dedup to one). -->
      <img src="https://img.naventcdn.com/avisos/1/2/360x266/99999.jpg" />
      <!-- UI chrome on the CDN but NOT under /avisos/ (must be excluded). -->
      <img src="https://img.naventcdn.com/empresas/logo.png" />
    </body></html>`;
    const result = Inmuebles24Scraper.parseHtml(domOnly);
    expect(result.source).toBe('inmuebles24');
    expect(result.address).toMatch(/Reforma/);
    expect(result.beds).toBe(3);
    expect(result.baths).toBe(2);
    expect(result.m2).toBe(120);
    expect(result.currency).toBe('MXN');
    expect(result.priceCents).toBe(380000000);
    const fee = result.fees?.find((f) => f.key === 'mantenimiento');
    expect(fee?.amountCents).toBe(620000);
    // One photo id, one size, anchored to /avisos/ — no variant dupes, no logo.
    expect(result.photos).toHaveLength(1);
    expect(result.photos[0]).toContain('/avisos/');
    expect(result.photos.some((u) => /logo\.png/.test(u))).toBe(false);
  });
});
