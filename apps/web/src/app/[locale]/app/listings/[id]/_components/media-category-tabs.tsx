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
              'rounded-lg border px-3.5 py-1.5 text-xs font-medium tabular-nums transition-colors duration-150 ease-out ' +
              (isActive
                ? 'border-sand-300/60 bg-sand-300/[0.12] text-sand-100'
                : 'border-white/[0.08] bg-surface-elevated text-neutral-400 hover:border-white/[0.16] hover:text-neutral-200')
            }
          >
            {label} <span className="text-neutral-400">{cat.count}</span>
          </button>
        );
      })}
    </div>
  );
}
