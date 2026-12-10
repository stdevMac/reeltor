import { describe, expect, it } from 'vitest';
import { deriveCategories, filterByCategory, type CategoryItem } from './media-categories';

const items: CategoryItem[] = [
  { id: 'a', roomTag: 'living' },
  { id: 'b', roomTag: 'living' },
  { id: 'c', roomTag: 'kitchen' },
  { id: 'd', roomTag: null },
];

describe('deriveCategories', () => {
  it('puts ALL first with the total count', () => {
    const cats = deriveCategories(items);
    expect(cats[0]).toEqual({ tag: 'all', count: 4 });
  });

  it('emits one chip per distinct present tag, with counts, in first-seen order', () => {
    const cats = deriveCategories(items).slice(1);
    expect(cats).toEqual([
      { tag: 'living', count: 2 },
      { tag: 'kitchen', count: 1 },
      { tag: 'general', count: 1 },
    ]);
  });

  it('treats a null roomTag as the "general" bucket', () => {
    const cats = deriveCategories([{ id: 'x', roomTag: null }]);
    expect(cats).toEqual([
      { tag: 'all', count: 1 },
      { tag: 'general', count: 1 },
    ]);
  });

  it('returns only ALL=0 for an empty list', () => {
    expect(deriveCategories([])).toEqual([{ tag: 'all', count: 0 }]);
  });
});

describe('filterByCategory', () => {
  it('returns every item for the ALL category', () => {
    expect(filterByCategory(items, 'all')).toHaveLength(4);
  });

  it('returns only items with the matching tag', () => {
    expect(filterByCategory(items, 'kitchen').map((i) => i.id)).toEqual(['c']);
  });

  it('maps a null roomTag into the general bucket', () => {
    expect(filterByCategory(items, 'general').map((i) => i.id)).toEqual(['d']);
  });
});
