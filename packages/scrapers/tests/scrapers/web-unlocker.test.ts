import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Agent } from 'undici';
import { describe, it, expect, vi } from 'vitest';
import {
  buildFirecrawlRequest,
  buildScrapingBeeUrl,
  fetchViaDirectHttp,
  fetchViaFirecrawl,
  fetchViaScrapingBee,
  assertPublicScrapeUrl,
  isPrivateScrapeHost,
  isPublicRequestHost,
  readScrapeBodyBounded,
} from '../../src/scrapers/web-unlocker';
import { GenericJsonLdScraper } from '../../src/scrapers/generic-jsonld';
import { parseListingTextRegex } from '../../src/scrapers/parse-listing-text';

describe('web-unlocker', () => {
  it('Firecrawl request carries country + languages + rawHtml + stealth', () => {
    const { endpoint, body } = buildFirecrawlRequest('https://x.test/p', {
      country: 'ES',
      languages: ['es-ES'],
    });
    expect(endpoint).toBe('https://api.firecrawl.dev/v2/scrape');
    expect(body).toMatchObject({
      url: 'https://x.test/p',
      formats: ['rawHtml'],
      proxy: 'stealth',
      location: { country: 'ES', languages: ['es-ES'] },
    });
  });

  it('ScrapingBee URL carries country_code + stealth_proxy + render_js', () => {
    const u = new URL(buildScrapingBeeUrl('https://x.test/p', 'KEY', { country: 'gb', languages: ['en-GB'] }));
    expect(u.searchParams.get('country_code')).toBe('gb');
    expect(u.searchParams.get('stealth_proxy')).toBe('true');
    expect(u.searchParams.get('render_js')).toBe('true');
    expect(u.searchParams.get('url')).toBe('https://x.test/p');
  });

  it('fetchViaFirecrawl returns rawHtml on success', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ success: true, data: { rawHtml: '<html>ok</html>' } }), { status: 200 }),
    ) as unknown as typeof fetch;
    const html = await fetchViaFirecrawl('https://x.test/p', 'KEY', { country: 'AR', languages: ['es-AR'] }, fetchImpl);
    expect(html).toBe('<html>ok</html>');
  });

  it('fetchViaFirecrawl throws on success:false', async () => {
    const fetchImpl = vi.fn(async () =>
      new Response(JSON.stringify({ success: false, error: 'blocked' }), { status: 200 }),
    ) as unknown as typeof fetch;
    await expect(
      fetchViaFirecrawl('https://x.test/p', 'KEY', { country: 'AR', languages: ['es-AR'] }, fetchImpl),
    ).rejects.toThrow(/blocked/);
  });

  it('fetchViaScrapingBee throws on non-2xx', async () => {
    const fetchImpl = vi.fn(async () => new Response('quota', { status: 402 })) as unknown as typeof fetch;
    await expect(
      fetchViaScrapingBee('https://x.test/p', 'KEY', { country: 'ar', languages: ['es-AR'] }, fetchImpl),
    ).rejects.toThrow(/402/);
  });
});

describe('web-unlocker deadlines', () => {
  it('destroys the pinned dispatcher on an error response instead of draining it', async () => {
    // close() waits for the unread body, which hung imports on large 403 pages.
    const close = vi.spyOn(Agent.prototype, 'close');
    const destroy = vi.spyOn(Agent.prototype, 'destroy');
    const original = globalThis.fetch;
    const stub = vi.fn(async () => new Response('x'.repeat(1000), { status: 403 }));
    globalThis.fetch = stub as unknown as typeof fetch;
    try {
      await expect(
        fetchViaDirectHttp(
          'https://portal.test/p',
          { country: 'AR', languages: ['es-AR'], resolveHost: async () => ['8.8.8.8'] },
          globalThis.fetch,
        ),
      ).rejects.toThrow(/403/);
      expect(destroy).toHaveBeenCalled();
      expect(close).not.toHaveBeenCalled();
    } finally {
      globalThis.fetch = original;
      close.mockRestore();
      destroy.mockRestore();
    }
  });

  it('times out when headers arrive but the body stalls', async () => {
    const server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' });
      res.write('<html>');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    const toLocal = ((_url: string, init?: RequestInit) =>
      fetch(`http://127.0.0.1:${port}/`, { signal: init?.signal })) as unknown as typeof fetch;
    const opts = {
      country: 'AR',
      languages: ['es-AR'],
      timeoutMs: 100,
      resolveHost: async () => ['8.8.8.8'],
    };
    try {
      await expect(fetchViaDirectHttp('https://portal.test/p', opts, toLocal)).rejects.toThrow(
        /timed out/,
      );
      await expect(fetchViaScrapingBee('https://portal.test/p', 'K', opts, toLocal)).rejects.toThrow(
        /timed out/,
      );
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});

describe('web-unlocker SSRF guard (L25) — direct Playwright fetch path', () => {
  it('isPrivateScrapeHost flags loopback / RFC1918 / link-local / IMDS', () => {
    expect(isPrivateScrapeHost('127.0.0.1')).toBe(true);
    expect(isPrivateScrapeHost('10.0.0.5')).toBe(true);
    expect(isPrivateScrapeHost('192.168.1.1')).toBe(true);
    expect(isPrivateScrapeHost('172.16.0.1')).toBe(true);
    expect(isPrivateScrapeHost('169.254.169.254')).toBe(true); // cloud metadata
    expect(isPrivateScrapeHost('::1')).toBe(true);
    expect(isPrivateScrapeHost('8.8.8.8')).toBe(false);
  });

  it('rejects a literal internal-IP URL up front', async () => {
    await expect(assertPublicScrapeUrl('http://169.254.169.254/latest/meta-data/')).rejects.toThrow();
    await expect(assertPublicScrapeUrl('http://127.0.0.1:8080/admin')).rejects.toThrow();
    await expect(assertPublicScrapeUrl('http://[::1]/')).rejects.toThrow();
  });

  it('rejects a non-http(s) protocol', async () => {
    await expect(assertPublicScrapeUrl('file:///etc/passwd')).rejects.toThrow();
  });

  it('rejects a hostname that resolves to a private IP', async () => {
    const resolveHost = vi.fn(async () => ['10.0.0.42']);
    await expect(
      assertPublicScrapeUrl('https://rebind.evil.test/', resolveHost),
    ).rejects.toThrow();
    expect(resolveHost).toHaveBeenCalledWith('rebind.evil.test');
  });

  it('returns the validated public IP so chromium can be pinned to it', async () => {
    const resolveHost = vi.fn(async () => ['203.0.113.10']);
    await expect(
      assertPublicScrapeUrl('https://bayut.com/property/1', resolveHost),
    ).resolves.toBe('203.0.113.10');
  });

  it('returns the literal public IP when the host is already an IP', async () => {
    await expect(assertPublicScrapeUrl('https://8.8.8.8/')).resolves.toBe('8.8.8.8');
  });
});

describe('web-unlocker redirect re-validation (isPublicRequestHost)', () => {
  it('blocks a redirect to a host that RESOLVES to a private IP (not just literals)', async () => {
    const resolveHost = vi.fn(async () => ['10.1.2.3']);
    await expect(
      isPublicRequestHost('https://rebind.evil.test/admin', resolveHost),
    ).resolves.toBe(false);
    expect(resolveHost).toHaveBeenCalledWith('rebind.evil.test');
  });

  it('blocks a redirect to a literal private/metadata IP', async () => {
    await expect(isPublicRequestHost('http://169.254.169.254/latest/')).resolves.toBe(false);
    await expect(isPublicRequestHost('http://127.0.0.1:8080/')).resolves.toBe(false);
  });

  it('allows a redirect to a host that resolves only to public IPs', async () => {
    const resolveHost = vi.fn(async () => ['203.0.113.9']);
    await expect(
      isPublicRequestHost('https://cdn.bayut.com/img.jpg', resolveHost),
    ).resolves.toBe(true);
  });

  it('blocks a non-http(s) sub-request', async () => {
    await expect(isPublicRequestHost('data:text/html,<x>')).resolves.toBe(false);
  });
});

describe('canonical 128-bit IPv6/IPv4 SSRF & parser hardening (Wave 6B)', () => {
  it('blocks hex-form IPv4-mapped IPv6, expanded IPv6, ::/96, NAT64, multicast, and reserved ranges', async () => {
    // WHATWG URL canonicalizes [::ffff:169.254.169.254] to [::ffff:a9fe:a9fe]
    const canonicalizedImds = new URL('http://[::ffff:169.254.169.254]/').hostname;
    expect(isPrivateScrapeHost(canonicalizedImds)).toBe(true);
    await expect(
      assertPublicScrapeUrl('http://[::ffff:169.254.169.254]/latest/meta-data/'),
    ).rejects.toThrow();

    for (const addr of [
      '::ffff:a9fe:a9fe',
      '::ffff:7f00:1',
      '::ffff:a00:1',
      '::ffff:ac10:1',
      '::ffff:c0a8:1',
      '0:0:0:0:0:ffff:a9fe:a9fe',
      '0:0:0:0:0:0:0:1',
      '0:0:0:0:0:0:0:0',
      '::169.254.169.254',
      '::a9fe:a9fe',
      '64:ff9b::169.254.169.254',
      '64:ff9b::a9fe:a9fe',
      '64:ff9b::10.0.0.1',
      'ff02::1',
      'fe80::1%eth0',
      '224.0.0.1',
      '240.0.0.1',
      '255.255.255.255',
    ]) {
      expect(isPrivateScrapeHost(addr), `expected ${addr} to be blocked`).toBe(true);
    }

    // Legitimate public IPv4 & IPv6 remain allowed
    expect(isPrivateScrapeHost('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateScrapeHost('1.1.1.1')).toBe(false);
  });

  it('GenericJsonLdScraper parses dot-thousands prices accurately ("250.000" -> 250000)', () => {
    const html = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'RealEstateListing',
      name: 'Departamento en Palermo',
      offers: { '@type': 'Offer', price: '250.000', priceCurrency: 'USD' },
    })}</script></head><body></body></html>`;
    const parsed = GenericJsonLdScraper.parseHtml(html);
    expect(parsed.priceCents).toBe(250_000 * 100);

    const htmlBig = `<html><head><script type="application/ld+json">${JSON.stringify({
      '@type': 'RealEstateListing',
      name: 'Casa',
      offers: { '@type': 'Offer', price: '250.000.000', priceCurrency: 'ARS' },
    })}</script></head><body></body></html>`;
    expect(GenericJsonLdScraper.parseHtml(htmlBig).priceCents).toBe(250_000_000 * 100);
  });

  it('parseListingTextRegex supports Portuguese diacritics and comma-thousands decimals', () => {
    const res1 = parseListingTextRegex(
      'Apartamento à venda em São Paulo, 3 quartos, 1,250.5 m², R$ 1.250.000',
    );
    expect(res1.neighborhood).toBe('São Paulo');
    expect(res1.m2).toBe(1250.5);
    expect(res1.priceCents).toBe(1_250_000 * 100);

    const res2 = parseListingTextRegex('Casa em Conceição. 2 quartos, 95 m².');
    expect(res2.neighborhood).toBe('Conceição');
    expect(res2.m2).toBe(95);
  });
});

describe('page charset', () => {
  const latin1 = (html: string, contentType: string) =>
    new Response(Buffer.from(html, 'latin1'), { headers: { 'content-type': contentType } });

  it('decodes ISO-8859-1 declared in the header or the page', async () => {
    expect(await readScrapeBodyBounded(latin1('<p>Habitação', 'text/html; charset=iso-8859-1'))).toBe('<p>Habitação');
    const page = '<html><meta charset="iso-8859-1"><p>Baños';
    expect(await readScrapeBodyBounded(latin1(page, 'text/html'))).toBe(page);
  });

  it('reads UTF-8 by default and with an unknown charset', async () => {
    expect(await readScrapeBodyBounded(new Response('<p>Baños'))).toBe('<p>Baños');
    const odd = new Response('<p>Baños', { headers: { 'content-type': 'text/html; charset=nope' } });
    expect(await readScrapeBodyBounded(odd)).toBe('<p>Baños');
  });
});
