import { describe, it, expect, vi, beforeEach } from 'vitest';
import { BayutScraper } from '../../src/scrapers/bayut-scraper';

const launchSpy = vi.fn();

vi.mock('playwright', () => ({
  chromium: {
    launch: (...args: unknown[]) => {
      launchSpy(...args);
      throw new Error('CHROMIUM_LAUNCH_REACHED');
    },
  },
}));

const scraper = new BayutScraper();

describe('BayutScraper via fetchUnlockedHtml (Rung 0 HTTP + SSRF guard)', () => {
  beforeEach(() => {
    launchSpy.mockClear();
  });

  it.each([
    'http://169.254.169.254/latest/meta-data/',
    'http://127.0.0.1:8080/admin',
    'http://10.0.0.5/',
    'http://[::1]/',
  ])('rejects private/literal-IP URL %s BEFORE dialing HTTP or Chromium', async (url) => {
    const fetchImpl = vi.fn();
    await expect(
      scraper.scrape(url, { fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(launchSpy).not.toHaveBeenCalled();
  });

  it('rejects a non-http(s) protocol before any navigation', async () => {
    const fetchImpl = vi.fn();
    await expect(
      scraper.scrape('file:///etc/passwd', { fetchImpl: fetchImpl as unknown as typeof fetch }),
    ).rejects.toThrow();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(launchSpy).not.toHaveBeenCalled();
  });

  it('rejects a hostname that resolves to a private IP (DNS rebinding)', async () => {
    const resolveHost = vi.fn(async () => ['10.1.2.3']);
    const fetchImpl = vi.fn();
    await expect(
      scraper.scrape('https://www.bayut.com/property/1', {
        resolveHost,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow();
    expect(resolveHost).toHaveBeenCalled();
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(launchSpy).not.toHaveBeenCalled();
  });

  it('scrapes Bayut at $0 via Rung 0 direct HTTP without launching Chromium', async () => {
    const resolveHost = vi.fn(async () => ['93.184.216.34']);
    const bayutHtml = `<!DOCTYPE html><html><head><title>Apartment for Sale in Demo District</title></head><body>
      <h1 aria-label="Property header">Apartment for Sale in Demo District</h1>
      <span aria-label="Price">AED 1,500,000</span>
      <span aria-label="Beds">2</span>
      <span aria-label="Baths">2</span>
      <span aria-label="Area">1,100 sqft</span>
      <img src="https://images.bayut.com/demo/photo-1.jpg" />
      <p>${'Demo Realty synthetic Bayut listing details. '.repeat(20)}</p>
    </body></html>`;
    const fetchImpl = vi.fn(async () => new Response(bayutHtml, { status: 200 }));

    const result = await scraper.scrape('https://www.bayut.com/property/1', {
      resolveHost,
      fetchImpl: fetchImpl as unknown as typeof fetch,
    });

    expect(result.source).toBe('bayut');
    expect(result.address).toContain('Demo District');
    expect(result.priceCents).toBe(150_000_000);
    expect(result.currency).toBe('AED');
    expect(launchSpy).not.toHaveBeenCalled();
  });

  it('falls back to Chromium pinned with --host-resolver-rules when direct HTTP is blocked', async () => {
    const resolveHost = vi.fn(async () => ['93.184.216.34']);
    const fetchImpl = vi.fn(async () => new Response('blocked', { status: 403 }));
    await expect(
      scraper.scrape('https://www.bayut.com/property/1', {
        resolveHost,
        fetchImpl: fetchImpl as unknown as typeof fetch,
      }),
    ).rejects.toThrow(/CHROMIUM_LAUNCH_REACHED/);
    expect(launchSpy).toHaveBeenCalledTimes(1);
    const launchArgs = launchSpy.mock.calls[0]?.[0] as { args?: string[] } | undefined;
    const rule = (launchArgs?.args ?? []).find((a) => a.startsWith('--host-resolver-rules'));
    expect(rule).toContain('MAP www.bayut.com 93.184.216.34');
  });
});
