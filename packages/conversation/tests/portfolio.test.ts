import { describe, expect, it } from 'vitest';
import {
  MAX_PORTFOLIO_CANDIDATES,
  renderPortfolioBlock,
  type PortfolioCandidate,
} from '../src/portfolio';

const candidate = (i: number): PortfolioCandidate => ({
  id: `id-${i}`,
  label: `Barrio ${i}`,
  operation: 'sale',
  propertyType: 'apartment',
  priceText: `USD ${100 + i}.000`,
  beds: 2,
  baths: 1,
  areaText: '55 m²',
  neighborhood: `Barrio ${i}`,
});

describe('renderPortfolioBlock', () => {
  it('numbers candidates so the model can reference them by index', () => {
    const block = renderPortfolioBlock([candidate(1), candidate(2)])!;
    expect(block).toContain('OTHER ACTIVE LISTINGS');
    expect(block).toContain('1) Barrio 1');
    expect(block).toContain('2) Barrio 2');
    expect(block).toContain('USD 101.000');
  });

  it('caps the candidate count', () => {
    const many = Array.from({ length: 30 }, (_, i) => candidate(i + 1));
    const block = renderPortfolioBlock(many)!;
    expect(block).toContain(`${MAX_PORTFOLIO_CANDIDATES}) Barrio ${MAX_PORTFOLIO_CANDIDATES}`);
    expect(block).not.toContain(`${MAX_PORTFOLIO_CANDIDATES + 1})`);
  });

  it('stays inside the per-reply token budget', () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      ...candidate(i + 1),
      label: 'x'.repeat(300),
      neighborhood: 'y'.repeat(300),
    }));
    // ~4 chars per token: 900 chars is roughly 225 tokens on top of the
    // ~1,800-token baseline in docs/PRICING.md.
    expect(renderPortfolioBlock(many)!.length).toBeLessThanOrEqual(900);
  });

  it('returns null for an empty candidate set', () => {
    expect(renderPortfolioBlock([])).toBeNull();
    expect(renderPortfolioBlock(null)).toBeNull();
  });

  it('omits missing fields instead of writing null', () => {
    const block = renderPortfolioBlock([
      {
        id: 'a',
        label: 'Solo',
        operation: null,
        propertyType: null,
        priceText: null,
        beds: null,
        baths: null,
        areaText: null,
        neighborhood: null,
      },
    ])!;
    expect(block).not.toMatch(/null|undefined/);
    expect(block).toContain('1) Solo');
  });
});
