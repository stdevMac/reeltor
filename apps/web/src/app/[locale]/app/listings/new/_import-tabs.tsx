'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

export function ImportMethodTabs({
  urlPanel,
  textPanel,
  flyerPanel,
  initialTab = 'url',
}: {
  urlPanel: ReactNode;
  textPanel: ReactNode;
  flyerPanel: ReactNode;
  initialTab?: 'url' | 'text' | 'flyer';
}) {
  const t = useTranslations('imports');
  const [active, setActive] = useState<'url' | 'text' | 'flyer'>(initialTab);

  const tabs: Array<{ id: 'url' | 'text' | 'flyer'; label: string }> = [
    { id: 'url', label: t('urlTab') },
    { id: 'text', label: t('pasteTextTab') },
    { id: 'flyer', label: t('flyerTab') },
  ];

  return (
    <div className="space-y-4">
      <div
        role="tablist"
        aria-label={t('methodAria')}
        className="flex flex-wrap gap-2 border-b border-white/[0.07] pb-3"
      >
        {tabs.map((tab) => {
          const on = active === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => setActive(tab.id)}
              className={`rounded-lg px-4 py-2 text-xs font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 ${
                on
                  ? 'bg-sand-200 text-neutral-950'
                  : 'border border-white/[0.08] bg-surface-elevated text-neutral-300 hover:border-white/[0.16] hover:text-neutral-100'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>
      <div hidden={active !== 'url'}>{urlPanel}</div>
      <div hidden={active !== 'text'}>{textPanel}</div>
      <div hidden={active !== 'flyer'}>{flyerPanel}</div>
    </div>
  );
}
