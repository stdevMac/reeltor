import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { ZonapropScraper } from '../../src/scrapers/zonaprop-scraper';
import { isChallengePage, usableListingOrThrow } from '../../src/scrapers/challenge';
import { buildScrapingBeeUrl, buildFirecrawlRequest, fetchViaScrapingBee, fetchViaFirecrawl } from '../../src/scrapers/web-unlocker';

const scraper = new ZonapropScraper();

const MODERN_FIXTURE = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), 'fixtures', 'zonaprop-modern.html'),
  'utf8',
);

const FIXTURE = `
<html><body>
  <h1 class="title-location">Av. Corrientes 1234, Balvanera, Capital Federal</h1>
  <div class="price-value">USD 320.000</div>
  <ul class="section-icon-features">
    <li>3 ambientes</li>
    <li>3 dorm.</li>
    <li>2 baños</li>
    <li>85 m² tot.</li>
    <li>72 m² cub.</li>
  </ul>
  <div class="section-expensas">Expensas $ 180.000</div>
  <div class="section-amenities">
    <span>Pileta</span>
    <span>Parrilla</span>
    <span>Seguridad 24hs</span>
  </div>
  <div class="section-description">Hermoso departamento luminoso al frente con balcon.</div>
  <div class="section-details">
    <span>1 cochera</span>
    <span>Piso 8</span>
    <span>A estrenar</span>
    <span>Frente</span>
  </div>
  <img data-src="https://img.zonaprop.com/listings/a.jpg" />
  <img data-src="https://img.zonaprop.com/listings/b.jpg" />
  <img data-src="https://img.zonaprop.com/listings/c.jpg" />
</body></html>
`;

describe('ZonapropScraper', () => {
  it('canHandle matches zonaprop URLs', () => {
    expect(scraper.canHandle('https://www.zonaprop.com.ar/propiedades/123.html')).toBe(true);
    expect(scraper.canHandle('https://zonaprop.com.ar/propiedades/123.html')).toBe(true);
    expect(scraper.canHandle('https://www.argenprop.com/123')).toBe(false);
  });

  it('parses basic listing fields', () => {
    const result = ZonapropScraper.parseHtml(FIXTURE);
    expect(result.source).toBe('zonaprop');
    expect(result.address).toMatch(/Corrientes/);
    expect(result.beds).toBe(3);
    expect(result.baths).toBe(2);
    expect(result.m2).toBe(85);
    expect(result.photos.length).toBeGreaterThanOrEqual(3);
  });

  it('extracts Argentina-specific fields', () => {
    const result = ZonapropScraper.parseHtml(FIXTURE);
    expect(result.m2Covered).toBe(72);
    expect(result.disposition).toMatch(/3 ambientes/);
    expect(result.parkingSpots).toBe(1);
    expect(result.floor).toMatch(/8/);
    expect(result.age).toMatch(/estrenar/);
    expect(result.orientation).toMatch(/Frente/);
  });

  it('extracts amenities', () => {
    const result = ZonapropScraper.parseHtml(FIXTURE);
    expect(result.amenities).toContain('Pileta');
    expect(result.amenities).toContain('Parrilla');
  });

  it('extracts expensas', () => {
    const result = ZonapropScraper.parseHtml(FIXTURE);
    expect(result.expensasCents).toBe(18000000);
  });

  it('extracts neighborhood from comma-separated address', () => {
    const result = ZonapropScraper.parseHtml(FIXTURE);
    expect(result.neighborhood).toBe('Balvanera');
  });

  it('extracts description', () => {
    const result = ZonapropScraper.parseHtml(FIXTURE);
    expect(result.descriptionLong).toMatch(/Hermoso departamento/);
  });

  it('extracts price fields', () => {
    const result = ZonapropScraper.parseHtml(FIXTURE);
    expect(result.currency).toBe('USD');
    expect(result.priceCents).toBe(32000000);
  });
});

// The modern Zonaprop page renders its data as JSON (schema.org ld+json +
// a price object) rather than the class-based HTML the legacy regex reads.
// The real markup changed, so the regex path now extracts almost nothing
// (no price, no photos, no address) — these tests pin the JSON parser
// against a trimmed real-page fixture. See fixtures/zonaprop-modern.html.
describe('ZonapropScraper — modern JSON page', () => {
  it('extracts core fields from the Apartment ld+json', () => {
    const r = ZonapropScraper.parseHtml(MODERN_FIXTURE);
    expect(r.source).toBe('zonaprop');
    expect(r.address).toMatch(/123 Maple St/);
    expect(r.neighborhood).toBe('Barrio Demo');
    expect(r.propertyType).toBe('apartment');
    expect(r.beds).toBe(1);
    expect(r.baths).toBe(1);
    expect(r.m2).toBe(62);
  });

  it('extracts price + currency from the JSON price object', () => {
    const r = ZonapropScraper.parseHtml(MODERN_FIXTURE);
    expect(r.currency).toBe('USD');
    // amount 1200 (whole units) → cents
    expect(r.priceCents).toBe(120000);
  });

  it('extracts the operation type from the page JSON (alquiler → rent)', () => {
    const r = ZonapropScraper.parseHtml(MODERN_FIXTURE);
    expect(r.operationType).toBe('rent');
  });

  it('extracts the listing headline as the title (ld+json name)', () => {
    const r = ZonapropScraper.parseHtml(MODERN_FIXTURE);
    expect(r.title).toMatch(/Alquiler Amoblado en Barrio Demo/);
    expect(r.address).toMatch(/123 Maple St/);
    expect(r.title).not.toBe(r.address);
  });

  it('maps venta → sale and temporal → temporary', () => {
    expect(
      ZonapropScraper.parseHtml(
        MODERN_FIXTURE.replace('"name":"alquiler"', '"name":"Venta"'),
      ).operationType,
    ).toBe('sale');
    expect(
      ZonapropScraper.parseHtml(
        MODERN_FIXTURE.replace('"name":"alquiler"', '"name":"Alquiler temporal"'),
      ).operationType,
    ).toBe('temporary');
  });

  it('merges legacy-HTML extras (amenities, parking, floor) into the JSON parse', () => {
    const withExtras =
      MODERN_FIXTURE +
      `<ul class="section-icon-features"><li>1 cochera</li></ul>` +
      `<div class="section-amenities"><span>Pileta</span><span>Parrilla</span></div>` +
      `<div class="section-details"><span>Piso 8</span><span>Frente</span></div>`;
    const r = ZonapropScraper.parseHtml(withExtras);
    expect(r.address).toMatch(/123 Maple St/);
    expect(r.photos.length).toBe(4);
    expect(r.parkingSpots).toBe(1);
    expect(r.amenities).toContain('Pileta');
    expect(r.floor).toMatch(/8/);
  });

  it('extracts the main photo gallery at the largest size, deduped (dropping smaller carousel group)', () => {
    const r = ZonapropScraper.parseHtml(MODERN_FIXTURE);
    expect(r.photos.length).toBe(4);
    for (const p of r.photos) {
      expect(p).toContain('imgar.zonapropcdn.com');
      expect(p).toContain('1200x1200');
      expect(p).not.toContain('?');
    }
    expect(new Set(r.photos).size).toBe(r.photos.length);
  });
});

// Zonaprop sits behind a Cloudflare managed challenge. A plain headless
// browser receives the "Un momento…" interstitial (CSP + scripts pointing at
// challenges.cloudflare.com, a window._cf_chl_opt blob), NOT the listing. The
// old scrape() parsed that page, found nothing, and returned an empty listing
// that the worker stored as a "succeeded" import — a silent-empty-success bug
// that left the new-listing form blank. usableListingOrThrow() turns both the
// challenge page and a dataless parse into a thrown error, so the worker marks
// the import failed and the UI can tell the user to add it manually.
describe('ZonapropScraper — anti-bot challenge guard', () => {
  const CHALLENGE_PAGE = `<!DOCTYPE html><html><head><title>Un momento…</title>
    <meta http-equiv="Content-Security-Policy" content="script-src https://challenges.cloudflare.com">
    <script>window._cf_chl_opt={cvId:'3'};</script></head>
    <body><div id="challenge-running"></div></body></html>`;

  it('detects the Cloudflare challenge page', () => {
    expect(isChallengePage(CHALLENGE_PAGE)).toBe(true);
  });

  it('does not flag a real listing page as a challenge', () => {
    expect(isChallengePage(MODERN_FIXTURE)).toBe(false);
  });

  it('throws on a challenge page instead of returning an empty listing', () => {
    expect(() => usableListingOrThrow(CHALLENGE_PAGE, ZonapropScraper.parseHtml, 'zonaprop')).toThrow(
      /challenge|blocked|anti-bot/i,
    );
  });

  it('throws when the page parses to no usable data', () => {
    expect(() =>
      usableListingOrThrow('<html><body>nothing here</body></html>', ZonapropScraper.parseHtml, 'zonaprop'),
    ).toThrow(/no listing data|blocked|challenge/i);
  });

  it('returns the parsed listing when the page has real data', () => {
    const r = usableListingOrThrow(MODERN_FIXTURE, ZonapropScraper.parseHtml, 'zonaprop');
    expect(r.address).toMatch(/123 Maple St/);
    expect(r.photos.length).toBe(4);
  });

  it('does NOT reject a real listing that also embeds cloudflare scripts', () => {
    const realPlusCfScripts =
      MODERN_FIXTURE +
      '<script src="https://challenges.cloudflare.com/turnstile/v0/api.js"></script>';
    const r = usableListingOrThrow(realPlusCfScripts, ZonapropScraper.parseHtml, 'zonaprop');
    expect(r.address).toMatch(/123 Maple St/);
    expect(r.photos.length).toBe(4);
  });
});

// A Cloudflare-native crawler can't bypass Cloudflare's own challenge, so URL
// import routes through a third-party web-unlocker (ScrapingBee) that solves
// the challenge server-side and returns the real HTML. Our existing JSON
// parser then runs unchanged. These tests pin the request shape + error
// handling; the live solve is the provider's job.
describe('ZonapropScraper — ScrapingBee web-unlocker', () => {
  const KEY = 'test-key-123';
  const TARGET =
    'https://www.zonaprop.com.ar/propiedades/clasificado/foo-59029877.html';

  it('builds a ScrapingBee request URL with JS render + stealth proxy + AR geo', () => {
    const u = new URL(buildScrapingBeeUrl(TARGET, KEY, { country: 'ar', languages: ['es-AR'] }));
    expect(u.origin + u.pathname).toBe('https://app.scrapingbee.com/api/v1/');
    expect(u.searchParams.get('api_key')).toBe(KEY);
    expect(u.searchParams.get('url')).toBe(TARGET);
    expect(u.searchParams.get('render_js')).toBe('true');
    expect(u.searchParams.get('stealth_proxy')).toBe('true');
    expect(u.searchParams.get('country_code')).toBe('ar');
  });

  it('returns the response body HTML on a 200', async () => {
    const fakeFetch = async () =>
      ({ ok: true, status: 200, text: async () => '<html>real listing</html>' }) as Response;
    const html = await fetchViaScrapingBee(TARGET, KEY, { country: 'ar', languages: ['es-AR'] }, fakeFetch);
    expect(html).toBe('<html>real listing</html>');
  });

  it('throws on a non-2xx ScrapingBee response', async () => {
    const fakeFetch = async () =>
      ({ ok: false, status: 422, text: async () => 'quota exceeded' }) as Response;
    await expect(
      fetchViaScrapingBee(TARGET, KEY, { country: 'ar', languages: ['es-AR'] }, fakeFetch),
    ).rejects.toThrow(/scrapingbee|422/i);
  });
});

// Firecrawl is the preferred web-unlocker: a single POST /v2/scrape with the
// stealth proxy solves Zonaprop's Cloudflare challenge server-side and returns
// the raw HTML, which our existing JSON parser reads unchanged. These tests pin
// the request shape + error handling; the live solve is the provider's job.
describe('ZonapropScraper — Firecrawl web-unlocker', () => {
  const KEY = 'fc-test-key-123';
  const TARGET =
    'https://www.zonaprop.com.ar/propiedades/clasificado/foo-59029877.html';

  it('builds a Firecrawl /v2/scrape request with rawHtml + stealth proxy + AR geo', () => {
    const { endpoint, body } = buildFirecrawlRequest(TARGET, { country: 'AR', languages: ['es-AR'] });
    expect(endpoint).toBe('https://api.firecrawl.dev/v2/scrape');
    expect(body.url).toBe(TARGET);
    // The parser reads ld+json <script> blocks and class-based HTML, so we need
    // the raw (un-cleaned) HTML, not Firecrawl's normalized `html`.
    expect(body.formats).toContain('rawHtml');
    // Cloudflare's managed challenge needs the stealth proxy tier.
    expect(body.proxy).toBe('stealth');
    expect(body.location).toEqual({ country: 'AR', languages: ['es-AR'] });
  });

  it('returns the rawHtml from a successful response', async () => {
    const fakeFetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          data: { rawHtml: '<html>real listing</html>' },
        }),
      }) as Response;
    const html = await fetchViaFirecrawl(TARGET, KEY, { country: 'AR', languages: ['es-AR'] }, fakeFetch);
    expect(html).toBe('<html>real listing</html>');
  });

  it('sends the API key as a Bearer token and POSTs the request body', async () => {
    let seenUrl: string | undefined;
    let seenInit: RequestInit | undefined;
    const fakeFetch = async (url: string | URL | Request, init?: RequestInit) => {
      seenUrl = String(url);
      seenInit = init;
      return {
        ok: true,
        status: 200,
        json: async () => ({ success: true, data: { rawHtml: '<html>ok</html>' } }),
      } as Response;
    };
    await fetchViaFirecrawl(TARGET, KEY, { country: 'AR', languages: ['es-AR'] }, fakeFetch as typeof fetch);
    expect(seenUrl).toBe('https://api.firecrawl.dev/v2/scrape');
    expect(seenInit?.method).toBe('POST');
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(seenInit?.body)).url).toBe(TARGET);
  });

  it('throws on a non-2xx Firecrawl response', async () => {
    const fakeFetch = async () =>
      ({ ok: false, status: 402, text: async () => 'payment required' }) as Response;
    await expect(
      fetchViaFirecrawl(TARGET, KEY, { country: 'AR', languages: ['es-AR'] }, fakeFetch),
    ).rejects.toThrow(/firecrawl|402/i);
  });

  it('throws when Firecrawl reports success:false', async () => {
    const fakeFetch = async () =>
      ({
        ok: true,
        status: 200,
        json: async () => ({ success: false, error: 'scrape failed' }),
      }) as Response;
    await expect(
      fetchViaFirecrawl(TARGET, KEY, { country: 'AR', languages: ['es-AR'] }, fakeFetch),
    ).rejects.toThrow(/firecrawl/i);
  });
});

describe('Zonaprop gallery', () => {
  const photos = (path: string, from: number, count: number) =>
    Array.from(
      { length: count },
      (_, i) => `<img src="https://imgar.zonapropcdn.com/avisos/${path}/360x266/${from + i}.jpg">`,
    ).join('');

  it.each([
    ['the posting id', '<script>{"postingId":"55512345"}</script>', '1/00/55512345'],
    ['an id split into path pieces', '<script>{"postingId":"55512345"}</script>', '1/00/55/51/23/45'],
    ['the canonical link', '<link rel="canonical" href="https://www.zonaprop.com.ar/depto-55512345.html">', '1/00/55/51/23/45'],
  ])('keeps its own photos over a bigger similar listing, by %s', (_, id, path) => {
    const page = `<h1>Depto</h1>${id}${photos(path, 100, 2)}${photos('1/00/77/00/00/01', 200, 5)}`;
    expect(ZonapropScraper.parseHtml(page).photos).toEqual([
      `https://imgar.zonapropcdn.com/avisos/${path}/1200x1200/100.jpg`,
      `https://imgar.zonapropcdn.com/avisos/${path}/1200x1200/101.jpg`,
    ]);
  });
});
