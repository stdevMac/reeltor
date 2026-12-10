import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  fetchUnlockedHtml,
  SCRAPE_MAX_BYTES,
  executeBrowserRouteHop,
  readScrapeBodyBoundedBytes,
} from '../../src/scrapers/web-unlocker';

const PRIOR = {
  fc: process.env.FIRECRAWL_API_KEY,
  sb: process.env.SCRAPINGBEE_API_KEY,
};

/** Public IP so cascade tests never depend on live DNS for the SSRF pre-flight. */
const publicResolve = async () => ['203.0.113.10'];

beforeEach(() => {
  process.env.FIRECRAWL_API_KEY = 'fc-key';
  process.env.SCRAPINGBEE_API_KEY = 'sb-key';
});

afterEach(() => {
  if (PRIOR.fc === undefined) delete process.env.FIRECRAWL_API_KEY;
  else process.env.FIRECRAWL_API_KEY = PRIOR.fc;
  if (PRIOR.sb === undefined) delete process.env.SCRAPINGBEE_API_KEY;
  else process.env.SCRAPINGBEE_API_KEY = PRIOR.sb;
});

describe('fetchUnlockedHtml provider cascade', () => {
  it('falls through to ScrapingBee when Firecrawl fails', async () => {
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('firecrawl')) {
        return new Response('boom', { status: 502 });
      }
      return new Response('<html>bee</html>', { status: 200 });
    }) as unknown as typeof fetch;

    const html = await fetchUnlockedHtml('https://www.zonaprop.com.ar/x.html', {
      country: 'AR',
      languages: ['es-AR'],
      fetchImpl,
      resolveHost: publicResolve,
    });
    expect(html).toContain('bee');
  });

  it('falls through to the browser provider when both API providers fail', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('down', { status: 500 }),
    ) as unknown as typeof fetch;
    const browser = vi.fn(async () => '<html>browser</html>');

    const html = await fetchUnlockedHtml('https://www.zonaprop.com.ar/x.html', {
      country: 'AR',
      languages: ['es-AR'],
      fetchImpl,
      browserImpl: browser,
      resolveHost: publicResolve,
    });
    expect(browser).toHaveBeenCalledTimes(1);
    expect(html).toContain('browser');
  });

  it('throws one aggregated error naming every provider that failed', async () => {
    const fetchImpl = vi.fn(
      async () => new Response('down', { status: 500 }),
    ) as unknown as typeof fetch;
    const browser = vi.fn(async () => {
      throw new Error('chromium missing');
    });

    await expect(
      fetchUnlockedHtml('https://www.zonaprop.com.ar/x.html', {
        country: 'AR',
        languages: ['es-AR'],
        fetchImpl,
        browserImpl: browser,
        resolveHost: publicResolve,
      }),
    ).rejects.toThrow(/firecrawl.*scrapingbee.*browser/is);
  });
});

describe('fetchUnlockedHtml SSRF guard at entry (H3b)', () => {
  it('refuses a private-IP URL before any provider call when FIRECRAWL_API_KEY is set', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html>nope</html>', { status: 200 }));
    const browser = vi.fn(async () => '<html>nope</html>');

    await expect(
      fetchUnlockedHtml('http://127.0.0.1/admin', {
        country: 'AR',
        languages: ['es-AR'],
        fetchImpl: fetchImpl as unknown as typeof fetch,
        browserImpl: browser,
      }),
    ).rejects.toMatchObject({ name: 'ScrapeSsrfError' });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(browser).not.toHaveBeenCalled();
  });

  it('refuses a host that resolves private before Firecrawl is dialed', async () => {
    const fetchImpl = vi.fn(async () => new Response('<html>nope</html>', { status: 200 }));
    const resolveHost = vi.fn(async () => ['10.0.0.9']);

    await expect(
      fetchUnlockedHtml('https://rebind.evil.test/listing', {
        country: 'AR',
        languages: ['es-AR'],
        fetchImpl: fetchImpl as unknown as typeof fetch,
        resolveHost,
        browserImpl: vi.fn(async () => '<html/>'),
      }),
    ).rejects.toMatchObject({ name: 'ScrapeSsrfError' });

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(resolveHost).toHaveBeenCalled();
  });
});

describe('fetchUnlockedHtml response size cap (M9)', () => {
  it('rejects a ScrapingBee-sized body that declares Content-Length over the cap', async () => {
    delete process.env.FIRECRAWL_API_KEY;
    process.env.SCRAPINGBEE_API_KEY = 'sb-key';
    const fetchImpl = vi.fn(async () =>
      new Response('x', {
        status: 200,
        headers: { 'content-length': String(SCRAPE_MAX_BYTES + 1) },
      }),
    ) as unknown as typeof fetch;

    await expect(
      fetchUnlockedHtml('https://www.zonaprop.com.ar/x.html', {
        country: 'AR',
        languages: ['es-AR'],
        fetchImpl,
        resolveHost: publicResolve,
        browserImpl: vi.fn(async () => {
          throw new Error('no browser');
        }),
      }),
    ).rejects.toThrow(/exceeds max|too.?large|Content-Length/i);
  });
});

/**
 * Browser-rung interceptor unit surface (H3b per-hop + M9 stream-cap).
 * These exercise executeBrowserRouteHop — the same function the Playwright
 * ctx.route handler calls for every request, including redirect hops.
 */
describe('browser route hop: per-hop SSRF + stream-cap (H3b/M9)', () => {
  it('blocks a private/metadata hop without dialing and never returns private content', async () => {
    const fetchImpl = vi.fn(async () => new Response('INSTANCE-ID-SECRET', { status: 200 }));

    const r = await executeBrowserRouteHop('http://169.254.169.254/latest/meta-data/', {
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(r).toEqual({ action: 'abort', reason: 'ssrf' });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(r).not.toMatchObject({ body: expect.anything() });
  });

  it('does not auto-follow redirects inside the hop (redirect: manual / maxRedirects 0)', async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return new Response(null, {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
      });
    }) as unknown as typeof fetch;

    const r = await executeBrowserRouteHop('https://www.zonaprop.com.ar/open-redirect', {
      fetchImpl,
      resolveHost: publicResolve,
    });

    expect(r.action).toBe('fulfill');
    if (r.action === 'fulfill') {
      expect(r.status).toBe(302);
      const loc = r.headers['location'] ?? r.headers['Location'];
      expect(loc).toMatch(/169\.254\.169\.254/);
    }
    // One dial only — the private Location must not be fetched in this hop.
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('public initial URL that redirects to private/metadata: second hop aborts; private body never returned', async () => {
    // Hop 1: public portal open-redirect → metadata IP (what the browser would see
    // after fulfill of a maxRedirects:0 / redirect:manual first response).
    const hop1Fetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return new Response('', {
        status: 302,
        headers: { Location: 'http://169.254.169.254/latest/meta-data/' },
      });
    }) as unknown as typeof fetch;

    const hop1 = await executeBrowserRouteHop('https://www.zonaprop.com.ar/propiedades/1.html', {
      fetchImpl: hop1Fetch,
      resolveHost: publicResolve,
    });
    expect(hop1.action).toBe('fulfill');
    if (hop1.action !== 'fulfill') throw new Error('expected fulfill');
    expect(hop1.status).toBe(302);
    // Fulfill must not smuggle private content from a follow we never did.
    expect(hop1.body.toString('utf8')).not.toContain('INSTANCE-ID');

    // Hop 2: browser issues the next request to Location; interceptor re-runs.
    const secretBody = 'INSTANCE-ID-SECRET-FROM-IMDS';
    const hop2Fetch = vi.fn(async () => new Response(secretBody, { status: 200 }));
    const hop2 = await executeBrowserRouteHop('http://169.254.169.254/latest/meta-data/', {
      fetchImpl: hop2Fetch as unknown as typeof fetch,
    });

    expect(hop2).toEqual({ action: 'abort', reason: 'ssrf' });
    expect(hop2Fetch).not.toHaveBeenCalled();
    // Critical: private response content must never be returned to the page.
    expect(JSON.stringify(hop2)).not.toContain(secretBody);
    expect(hop2).not.toMatchObject({ action: 'fulfill' });
  });

  it('rejects an oversize body mid-stream when Content-Length is absent (no full buffer)', async () => {
    const maxBytes = 1024;
    const chunk = new Uint8Array(200).fill(0x61); // 'a'
    let enqueued = 0;
    let pullCount = 0;
    let cancelCount = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        pullCount += 1;
        // Keep enqueuing past the cap so a mid-stream reject is forced.
        if (enqueued > maxBytes + 500) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
        enqueued += chunk.byteLength;
      },
      cancel() {
        cancelCount += 1;
      },
    });

    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.redirect).toBe('manual');
      return new Response(stream, {
        status: 200,
        headers: { 'content-type': 'text/html' }, // deliberately no Content-Length
      });
    }) as unknown as typeof fetch;

    const r = await executeBrowserRouteHop('https://www.zonaprop.com.ar/huge.html', {
      fetchImpl,
      resolveHost: publicResolve,
      maxBytes,
    });

    expect(r).toEqual({ action: 'abort', reason: 'too_large' });
    // Must not return a body that already exceeded the cap.
    expect(r).not.toMatchObject({ action: 'fulfill' });
    // Mid-stream proof: reader must cancel once total crosses maxBytes.
    // A full-buffer-then-check implementation would pull until close (enqueued
    // >> maxBytes + 500) without cancel; we require cancel and a bounded pull count.
    expect(cancelCount).toBeGreaterThanOrEqual(1);
    // 200-byte chunks → cross 1024 after 6 pulls; allow a couple of extra pulls
    // for stream scheduling, but never near the "drain to close" path.
    expect(pullCount).toBeLessThan(12);
    expect(enqueued).toBeLessThan(maxBytes + chunk.byteLength * 3);
  });

  it('readScrapeBodyBoundedBytes cancels the stream as soon as the cap is crossed', async () => {
    // Direct unit of M9: property failure if we only buffered then checked.
    const maxBytes = 500;
    let cancelCount = 0;
    let pulledBytes = 0;
    const chunk = new Uint8Array(100).fill(0x62);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (pulledBytes > maxBytes + 1000) {
          controller.close();
          return;
        }
        controller.enqueue(chunk);
        pulledBytes += chunk.byteLength;
      },
      cancel() {
        cancelCount += 1;
      },
    });
    const res = new Response(stream, { status: 200 });
    await expect(readScrapeBodyBoundedBytes(res, maxBytes)).rejects.toThrow(
      /exceeds max/i,
    );
    expect(cancelCount).toBeGreaterThanOrEqual(1);
    // Stopped near the cap, not after draining a 1.5KB+ surplus.
    expect(pulledBytes).toBeLessThan(maxBytes + chunk.byteLength * 2);
  });

  it('rejects when Content-Length alone exceeds the cap (no fulfill body)', async () => {
    // Oversized declared length — hop must abort as too_large and must not
    // fulfill with any body bytes (Content-Length early path).
    const fetchImpl = vi.fn(async () =>
      new Response('x', {
        status: 200,
        headers: { 'content-length': String(SCRAPE_MAX_BYTES + 1) },
      }),
    ) as unknown as typeof fetch;

    const r = await executeBrowserRouteHop('https://www.zonaprop.com.ar/cl.html', {
      fetchImpl,
      resolveHost: publicResolve,
    });

    expect(r).toEqual({ action: 'abort', reason: 'too_large' });
    expect(r).not.toMatchObject({ action: 'fulfill' });
  });
});
