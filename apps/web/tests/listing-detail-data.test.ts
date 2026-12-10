import { describe, expect, it, vi } from 'vitest';
import { loadListingDetailData } from '../src/lib/listing-detail-data';

describe('loadListingDetailData', () => {
  it('loads only the projection for a sample listing', async () => {
    const sample = vi.fn().mockResolvedValue({ id: 'sample-1' });
    const real = vi.fn().mockResolvedValue({ matches: ['lead'] });

    const result = await loadListingDetailData(true, { sample, real });

    expect(result).toEqual({ kind: 'sample', preview: { id: 'sample-1' } });
    expect(sample).toHaveBeenCalledOnce();
    expect(real).not.toHaveBeenCalled();
  });

  it('keeps the complete real-listing loader path', async () => {
    const sample = vi.fn().mockResolvedValue({ id: 'sample-1' });
    const real = vi.fn().mockResolvedValue({ matches: ['lead'], analytics: { view: 2 } });

    const result = await loadListingDetailData(false, { sample, real });

    expect(result).toEqual({ kind: 'real', data: { matches: ['lead'], analytics: { view: 2 } } });
    expect(real).toHaveBeenCalledOnce();
    expect(sample).not.toHaveBeenCalled();
  });
});
