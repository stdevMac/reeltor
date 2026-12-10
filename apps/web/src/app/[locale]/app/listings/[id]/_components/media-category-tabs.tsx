'use client';

import { deriveCategories, type CategoryItem } from './media-categories';

export function MediaCategoryTabs({
  items,
  active,
  allLabel,
  tagLabels,
  onSelect,
}: {
  items: CategoryItem[];
  active: string;
  allLabel: string;
  // roomTag -> localized label; the synthetic "general" bucket must be present.
  tagLabels: Record<string, string>;
  onSelect: (tag: string) => void;
}) {
  const categories = deriveCategories(items);
  return (
    <div className="flex flex-wrap gap-2">
      {categories.map((cat) => {
        const isActive = cat.tag === active;
        const label = cat.tag === 'all' ? allLabel : (tagLabels[cat.tag] ?? cat.tag);
        return (
          <button
            key={cat.tag}
            type="button"
            aria-pressed={isActive}
            onClick={() => onSelect(cat.tag)}
            className={
              'rounded-full border px-3.5 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] transition ' +
              (isActive
                ? 'border-sand-300/60 bg-sand-300/[0.12] text-sand-100'
                : 'border-white/10 bg-white/[0.02] text-neutral-400 hover:border-white/20 hover:text-neutral-200')
            }
          >
            {label} <span className="text-neutral-500">{cat.count}</span>
          </button>
        );
      })}
    </div>
  );
}
