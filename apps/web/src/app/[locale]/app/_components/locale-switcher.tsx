'use client';

import { useEffect, useId, useRef, useState, useTransition } from 'react';
import { useTranslations } from 'next-intl';
import { Check, CaretDown } from '@phosphor-icons/react';
import { motion } from 'framer-motion';
import { locales, type Locale } from '@reeltor/i18n';
import { usePathname, useRouter } from '@/i18n/navigation';
import { LocaleFlag } from './locale-flags';

/**
 * Flag-first language picker with a glassmorphic floating pill and an
 * animated popover menu. Each locale is represented by its country flag
 * alongside the human-readable label, giving the switcher an elegant,
 * gallery-like feel.
 *
 * Variants:
 *   - 'floating' — fixed bottom-right pill for authenticated app pages.
 *     Glassmorphic backdrop-blur, shadow depth, spring-animated menu
 *     that expands upward with staggered children.
 *   - 'inline'   — relatively-positioned trigger for nav bars, drawers,
 *     and the mobile more-sheet. Same menu, drops downward.
 *
 * Accessibility: trigger has aria-haspopup="menu" + aria-expanded; menu
 * uses role="menu" with role="menuitemradio" items; Escape closes and
 * restores focus; arrow keys rove between items. Menu items stay mounted
 * (hidden via pointer-events + aria-hidden when closed) so data-locale
 * test hooks resolve without opening.
 */

const menuTransition = {
  type: 'spring' as const,
  stiffness: 380,
  damping: 28,
  staggerChildren: 0.04,
  delayChildren: 0.03,
};

const menuExitTransition = {
  type: 'spring' as const,
  stiffness: 380,
  damping: 28,
  staggerChildren: 0.03,
  staggerDirection: -1,
};

const menuVariants = {
  open: {
    opacity: 1,
    scale: 1,
    y: 0,
    transition: menuTransition,
  },
  closed: {
    opacity: 0,
    scale: 0.92,
    y: 6,
    transition: menuExitTransition,
  },
};

const itemVariants = {
  open: { opacity: 1, x: 0 },
  closed: { opacity: 0, x: -6 },
};

export function LocaleSwitcher({
  currentLocale,
  variant = 'floating',
}: {
  currentLocale: Locale;
  variant?: 'floating' | 'inline';
}) {
  const t = useTranslations('localeSwitcher');
  const router = useRouter();
  const pathname = usePathname() ?? '/';
  const [pending, startTransition] = useTransition();
  const [open, setOpen] = useState(false);

  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const menuId = useId();

  // Close on Escape (restoring focus to the trigger) and on outside click.
  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    function onClick(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  // When the menu opens, move focus to the active item so keyboard users land
  // somewhere sensible.
  useEffect(() => {
    if (!open) return;
    const active = menuRef.current?.querySelector<HTMLButtonElement>(
      '[data-active="true"]',
    );
    (active ?? menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]'))?.focus();
  }, [open]);

  const onPick = (next: Locale): void => {
    setOpen(false);
    if (next === currentLocale) return;
    startTransition(() => {
      router.replace(pathname, { locale: next });
    });
  };

  // Roving focus between menu items with the arrow keys.
  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const items = Array.from(
      menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]') ?? [],
    );
    if (items.length === 0) return;
    const idx = items.findIndex((el) => el === document.activeElement);
    const nextIdx =
      e.key === 'ArrowDown'
        ? (idx + 1) % items.length
        : (idx - 1 + items.length) % items.length;
    items[nextIdx]?.focus();
  };

  const isFloating = variant === 'floating';

  // Floating: bottom-right, hidden on mobile to avoid fighting the tab bar
  // (the more-sheet carries its own inline LocaleSwitcher for mobile).
  const wrapperCls = isFloating
    ? 'fixed bottom-[76px] right-4 z-[60] hidden lg:block lg:bottom-6 lg:right-6'
    : 'relative inline-flex';

  const currentLabel = t(`label.${currentLocale}`);

  const triggerBase =
    'inline-flex items-center gap-2 rounded-full border transition-all duration-200 disabled:cursor-not-allowed text-left';

  const triggerFloating =
    'px-3 py-2 text-neutral-200 ' +
    'border-white/[0.06] bg-canvas/85 backdrop-blur-2xl ' +
    'shadow-[0_8px_32px_-8px_rgba(0,0,0,0.5),inset_0_1px_0_rgba(255,255,255,0.06)] ' +
    'hover:border-white/[0.14] hover:bg-canvas/90 hover:text-neutral-50 ' +
    'hover:shadow-[0_12px_40px_-10px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.08)]';

  const triggerInline =
    // RESP (mobile audit #12): the inline pill (mobile more-sheet) was ~31px;
    // min-h-[44px] makes it a proper touch target.
    'min-h-[44px] px-2.5 py-1.5 text-neutral-300 ' +
    'border-white/[0.08] bg-canvas/95 backdrop-blur-md ' +
    'hover:border-white/20 hover:text-neutral-100';

  const triggerOpen = 'border-white/20 text-neutral-100';

  return (
    <div
      ref={rootRef}
      data-testid={isFloating ? 'locale-switcher' : 'locale-switcher-inline'}
      data-pending={pending ? 'true' : 'false'}
      className={wrapperCls + (pending ? ' opacity-60' : '')}
    >
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={menuId}
        aria-label={t('ariaLabel')}
        disabled={pending}
        onClick={() => setOpen((v) => !v)}
        className={
          triggerBase +
          ' ' +
          (isFloating ? triggerFloating : triggerInline) +
          ' ' +
          (open ? triggerOpen : '')
        }
      >
        <LocaleFlag locale={currentLocale} size={17} />
        <span className="font-sans text-[11px] font-medium uppercase tracking-[0.12em]">
          {currentLabel}
        </span>
        <CaretDown
          size={9}
          weight="bold"
          aria-hidden="true"
          className={`text-neutral-500 transition-transform duration-200 ${
            open ? 'rotate-180' : ''
          }`}
        />
      </button>

      <motion.div
        ref={menuRef}
        id={menuId}
        role="menu"
        aria-label={t('menuLabel')}
        aria-orientation="vertical"
        aria-hidden={!open}
        onKeyDown={onMenuKeyDown}
        initial={false}
        animate={open ? 'open' : 'closed'}
        variants={menuVariants}
        className={
          'absolute right-0 z-[70] min-w-[13rem] overflow-hidden rounded-2xl border border-white/[0.08] bg-canvas/90 p-1.5 shadow-[0_16px_48px_-12px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.06)] backdrop-blur-2xl ' +
          (isFloating ? 'bottom-full mb-2 origin-bottom' : 'top-full mt-2 origin-top') +
          (!open ? ' pointer-events-none' : '')
        }
      >
        {locales.map((l) => {
          const isActive = l === currentLocale;
          const full = t.has(`fullLabel.${l}`)
            ? t(`fullLabel.${l}`)
            : t(`label.${l}`);
          return (
            <motion.button
              key={l}
              type="button"
              role="menuitemradio"
              aria-checked={isActive}
              aria-current={isActive ? 'true' : undefined}
              aria-label={
                isActive
                  ? t('current', { locale: l })
                  : t('switchTo', { locale: l })
              }
              tabIndex={open ? 0 : -1}
              data-locale={l}
              data-active={isActive ? 'true' : 'false'}
              onClick={() => onPick(l)}
              variants={itemVariants}
              transition={{ type: 'spring', stiffness: 300, damping: 24 }}
              className={
                'flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left text-[13px] transition-colors duration-150 ' +
                (isActive
                  ? 'bg-white/[0.08] text-neutral-50'
                  : 'text-neutral-300 hover:bg-white/[0.04] hover:text-neutral-100')
              }
            >
              <span className="flex items-center gap-2.5">
                <LocaleFlag locale={l} size={20} />
                <span>{full}</span>
              </span>
              {isActive && (
                <Check
                  size={14}
                  weight="bold"
                  aria-hidden="true"
                  className="shrink-0 text-sand-200"
                />
              )}
            </motion.button>
          );
        })}
      </motion.div>
    </div>
  );
}
