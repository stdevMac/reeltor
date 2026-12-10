'use client';

import { Plus, Minus } from '@phosphor-icons/react';
import { useState } from 'react';

interface FaqAccordionProps {
  items: { q: string; a: string }[];
}

export function FaqAccordion({ items }: FaqAccordionProps) {
  const [openIndex, setOpenIndex] = useState<number | null>(null);

  return (
    <div className="divide-y divide-white/[0.06] border-y border-white/[0.06]">
      {items.map((item, i) => (
        <div key={i}>
          <button
            type="button"
            onClick={() => setOpenIndex(openIndex === i ? null : i)}
            className="group flex w-full items-center justify-between gap-6 py-6 text-left transition md:py-8"
            aria-expanded={openIndex === i}
            aria-controls={`faq-panel-${i}`}
          >
            <h3
              id={`faq-q-${i}`}
              className="font-display text-[18px] font-medium leading-snug tracking-tight text-neutral-50 md:text-[22px]"
            >
              {item.q}
            </h3>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-white/10 text-neutral-400 transition group-hover:border-white/20">
              {openIndex === i ? (
                <Minus size={14} weight="bold" />
              ) : (
                <Plus size={14} weight="bold" />
              )}
            </span>
          </button>
          <div
            id={`faq-panel-${i}`}
            role="region"
            aria-labelledby={`faq-q-${i}`}
            className="grid transition-[grid-template-rows] duration-300 ease-out"
            style={{
              gridTemplateRows: openIndex === i ? '1fr' : '0fr',
            }}
          >
            <div className="overflow-hidden" aria-hidden={openIndex !== i}>
              <p className="pb-6 max-w-[56ch] text-balance text-[14.5px] leading-relaxed text-neutral-400 md:pb-8 md:text-[15.5px]">
                {item.a}
              </p>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}
