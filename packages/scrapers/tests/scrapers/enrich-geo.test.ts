import { describe, it, expect, vi } from 'vitest';
import { resolveImportGeo } from '../../src/scrapers/enrich-geo';

describe('resolveImportGeo', () => {
  it('passes through a valid scraped pin without calling the geocoder', async () => {
    const geocodeFn = vi.fn();
    const r = await resolveImportGeo(
      { lat: -34.6037, lng: -58.3816, address: 'Av. Corrientes 1200', market: 'AR' },
      geocodeFn,
    );
    expect(r).toEqual({ lat: -34.6037, lng: -58.3816 });
    expect(geocodeFn).not.toHaveBeenCalled();
  });

  it('geocodes the address when no pin is present', async () => {
    const geocodeFn = vi.fn(async () => ({ lat: 25.1972, lng: 55.2744 }));
    const r = await resolveImportGeo(
      { address: 'Burj Khalifa', neighborhood: 'Downtown', city: 'Dubai', market: 'UAE' },
      geocodeFn,
    );
    expect(r).toEqual({ lat: 25.1972, lng: 55.2744 });
    expect(geocodeFn).toHaveBeenCalledOnce();
    const [query, market] = geocodeFn.mock.calls[0] as unknown as [string, string];
    expect(query).toContain('Burj Khalifa');
    expect(query).toContain('Downtown');
    expect(query).toContain('Dubai');
    expect(market).toBe('UAE');
  });

  it('returns null when the geocoder finds nothing', async () => {
    const geocodeFn = vi.fn(async () => null);
    const r = await resolveImportGeo({ address: 'nowhere', market: 'US' }, geocodeFn);
    expect(r).toBeNull();
  });

  it('returns null (no geocoder call) when there is no address to geocode', async () => {
    const geocodeFn = vi.fn();
    const r = await resolveImportGeo({ market: 'AR' }, geocodeFn);
    expect(r).toBeNull();
    expect(geocodeFn).not.toHaveBeenCalled();
  });

  it('treats a half pin (lat only) as no pin and geocodes', async () => {
    const geocodeFn = vi.fn(async () => ({ lat: 1, lng: 2 }));
    const r = await resolveImportGeo(
      { lat: -34.6, address: 'Av. Santa Fe 1234' } as { lat?: number; lng?: number; address?: string },
      geocodeFn,
    );
    expect(geocodeFn).toHaveBeenCalledOnce();
    expect(r).toEqual({ lat: 1, lng: 2 });
  });

  it('rejects an out-of-range scraped pin and geocodes instead', async () => {
    const geocodeFn = vi.fn(async () => ({ lat: 10, lng: 20 }));
    const r = await resolveImportGeo(
      { lat: 999, lng: 0, address: 'somewhere' },
      geocodeFn,
    );
    expect(geocodeFn).toHaveBeenCalledOnce();
    expect(r).toEqual({ lat: 10, lng: 20 });
  });

  it('rejects an out-of-range geocoder result', async () => {
    const geocodeFn = vi.fn(async () => ({ lat: 200, lng: 0 }));
    const r = await resolveImportGeo({ address: 'x' }, geocodeFn);
    expect(r).toBeNull();
  });

  it('dedupes repeated address segments in the query', async () => {
    const geocodeFn = vi.fn(async () => ({ lat: 1, lng: 2 }));
    await resolveImportGeo(
      { address: 'Palermo', neighborhood: 'Palermo', city: 'CABA' },
      geocodeFn,
    );
    const [query] = geocodeFn.mock.calls[0] as unknown as [string];
    // 'Palermo' should appear once, not twice.
    expect(query.match(/Palermo/g)?.length).toBe(1);
  });

  it('never throws when the geocoder rejects — resolves to null', async () => {
    const geocodeFn = vi.fn(async () => {
      throw new Error('boom');
    });
    await expect(
      resolveImportGeo({ address: 'x' }, geocodeFn),
    ).resolves.toBeNull();
  });
});
