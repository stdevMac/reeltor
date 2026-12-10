'use client';

import { useState, type ReactNode } from 'react';
import { useTranslations } from 'next-intl';

export function ImportMethodTabs({
  urlPanel,
  textPanel,
  flyerPanel,
}: {
  urlPanel: ReactNode;
  textPanel: ReactNode;
  flyerPanel: ReactNode;
}) {
  const t = useTranslations('imports');
  const [active, setActive] = useState<'url' | 'text' | 'flyer'>('url');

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
              className={`rounded-full px-4 py-1.5 text-[13px] font-medium transition ${
                on
                  ? 'bg-sand-200 text-neutral-950'
                  : 'border border-white/10 bg-white/[0.02] text-neutral-300 hover:border-white/25 hover:text-neutral-100'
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
