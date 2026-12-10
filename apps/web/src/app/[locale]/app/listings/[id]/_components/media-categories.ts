/**
 * DOM-free helpers behind the Fotos-tab category chips. A photo with no
 * roomTag is bucketed as "general" so it's always reachable. Kept pure so it
 * runs under Vitest's node environment, like photo-reorder.ts.
 */

export interface CategoryItem {
  id: string;
  roomTag: string | null;
}

/** "all" is the synthetic first chip; the rest are real room tags. */
export interface Category {
  tag: string;
  count: number;
}

function bucketOf(item: CategoryItem): string {
  return item.roomTag ?? 'general';
}

/** ALL (total) first, then one chip per distinct present tag in first-seen order. */
export function deriveCategories(items: CategoryItem[]): Category[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const tag = bucketOf(item);
    counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  const rest: Category[] = [...counts.entries()].map(([tag, count]) => ({ tag, count }));
  return [{ tag: 'all', count: items.length }, ...rest];
}

/** Filter to a single category; "all" passes everything through. */
export function filterByCategory<T extends CategoryItem>(items: T[], tag: string): T[] {
  if (tag === 'all') return items;
  return items.filter((item) => bucketOf(item) === tag);
}
