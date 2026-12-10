'use client';

import { useEffect, useRef, useState } from 'react';
import { CaretUpDown, Cookie, Gear, ShieldCheck, Translate } from '@phosphor-icons/react';
import { Link, usePathname, useRouter } from '@/i18n/navigation';
import type { Locale } from '@reeltor/i18n';
import { LocaleFlag } from './locale-flags';
import { APP_EYEBROW } from '@/components/app-chrome';

export interface AccountSummary {
  name: string;
  email: string;
  image: string | null;
  fallbackImage?: string | null;
  planLabel: string;
  locale: Locale;
}

export interface AccountMenuLabels {
  trigger: string;
  settings: string;
  admin: string;
  language: string;
  cookies: string;
  languages: Record<Locale, string>;
}

export function accountInitials(name: string, email: string): string {
  const words = name.trim().split(/\s+/u).filter(Boolean);
  if (words.length > 1) {
    return `${words[0]?.[0] ?? ''}${words.at(-1)?.[0] ?? ''}`.toLocaleUpperCase();
  }
  const source = words[0] || email.split('@')[0] || '?';
  return source.slice(0, 1).toLocaleUpperCase();
}

export function AccountAvatar({
  account,
  className,
  testId,
}: {
  account: AccountSummary;
  className: string;
  testId?: string;
}) {
  const [failedImages, setFailedImages] = useState<string[]>([]);
  const imageCandidates = [account.image, account.fallbackImage].filter(
    (url): url is string => Boolean(url),
  );
  const imageUrl = imageCandidates.find(
    (url, index) =>
      imageCandidates.indexOf(url) === index && !failedImages.includes(url),
  );

  return (
    <span data-testid={testId} className={className}>
      {imageUrl ? (
        // Auth provider URLs are dynamic; a plain image avoids a remote-host allowlist.
        // eslint-disable-next-line @next/next/no-img-element
        <img
          src={imageUrl}
          alt={account.name}
          referrerPolicy="no-referrer"
          onError={() =>
            setFailedImages((failed) =>
              failed.includes(imageUrl) ? failed : [...failed, imageUrl],
            )
          }
          className="h-full w-full object-cover"
        />
      ) : accountInitials(account.name, account.email)}
    </span>
  );
}

export function AccountMenu({
  account,
  labels,
  signOut,
  isAdmin = false,
  onCookiePreferences,
}: {
  account: AccountSummary;
  labels: AccountMenuLabels;
  signOut: React.ReactNode;
  /** Server-verified via isAdminEmail(); controls the /app/admin menu item only.
   *  The route itself stays guarded by requireAdmin (stealth 404). */
  isAdmin?: boolean;
  onCookiePreferences?: (restoreTarget?: HTMLElement | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const openingFocusRef = useRef<'first' | 'last'>('first');
  const pathname = usePathname() || '/app';
  const router = useRouter();
  const menuId = 'sidebar-account-menu';

  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
    const initialItems = items();
    (openingFocusRef.current === 'last' ? initialItems.at(-1) : initialItems[0])?.focus();
    const close = () => {
      setOpen(false);
      triggerRef.current?.focus();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') close();
      if (event.key === 'Tab') setOpen(false);
      if (event.key === 'Home' || event.key === 'End') {
        event.preventDefault();
        const menuItems = items();
        (event.key === 'Home' ? menuItems[0] : menuItems.at(-1))?.focus();
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const menuItems = items();
        const current = menuItems.indexOf(document.activeElement as HTMLElement);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        menuItems[(current + delta + menuItems.length) % menuItems.length]?.focus();
      }
    };
    const onPointerDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [open]);

  return (
    <div
      ref={rootRef}
      data-testid="account-surface"
      className="relative border-t border-white/[0.08] px-2 pb-2 pt-2 group-data-[collapsed=true]/sidebar:px-2 group-data-[collapsed=true]/sidebar:pb-2"
    >
      {open && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={labels.trigger}
          className="absolute bottom-full left-2 z-50 mb-2 w-56 overflow-hidden rounded-xl border border-white/[0.08] bg-surface-elevated p-2 shadow-2xl shadow-black/50"
        >
          <Link href="/app/settings" role="menuitem" onClick={() => setOpen(false)} className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-neutral-200 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-50">
            <Gear size={16} weight="regular" aria-hidden="true" />
            {labels.settings}
          </Link>
          {isAdmin && (
            <Link
              href="/app/admin"
              role="menuitem"
              onClick={() => setOpen(false)}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-xs font-medium text-neutral-200 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-50"
            >
              <ShieldCheck size={16} weight="regular" aria-hidden="true" />
              {labels.admin}
            </Link>
          )}
          <div className="my-1 border-t border-white/[0.08]" />
          <p className={`flex items-center gap-2 px-2.5 py-1 ${APP_EYEBROW} text-neutral-500`}>
            <Translate size={14} aria-hidden="true" /> {labels.language}
          </p>
          {(['en', 'es-AR', 'pt-BR'] as const).map((locale) => (
            <button
              key={locale}
              type="button"
              role="menuitem"
              onClick={() => {
                setOpen(false);
                if (locale === account.locale) {
                  triggerRef.current?.focus();
                } else {
                  router.replace(pathname, { locale });
                }
              }}
              aria-current={locale === account.locale ? 'true' : undefined}
              className="flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left text-xs font-medium text-neutral-300 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-50"
            >
              <span className="flex items-center gap-2.5">
                <LocaleFlag locale={locale} size={16} />
                {labels.languages[locale]}
              </span>
              {locale === account.locale && <span className="h-1.5 w-1.5 rounded-full bg-sand-200" />}
            </button>
          ))}
          {onCookiePreferences && (
            <button type="button" role="menuitem" onClick={() => { setOpen(false); onCookiePreferences(triggerRef.current); }} className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs font-medium text-neutral-300 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-50">
              <Cookie size={16} aria-hidden="true" /> {labels.cookies}
            </button>
          )}
          <div className="my-1 border-t border-white/[0.08]" />
          <div role="none" className="px-2.5 py-2 text-xs text-neutral-300 [&_button]:w-full [&_button]:text-left [&_button]:transition-colors [&_button]:duration-150 [&_button]:ease-out [&_button:hover]:text-neutral-50">
            {signOut}
          </div>
        </div>
      )}

      <button
        ref={triggerRef}
        type="button"
        aria-label={labels.trigger}
        aria-haspopup="menu"
        aria-controls={menuId}
        aria-expanded={open}
        onClick={() => {
          openingFocusRef.current = 'first';
          setOpen((value) => !value);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            openingFocusRef.current = event.key === 'ArrowUp' ? 'last' : 'first';
            setOpen(true);
          }
        }}
        className="group/account flex w-full items-center gap-2.5 rounded-xl border border-white/[0.08] bg-surface p-2 text-left transition-colors duration-150 ease-out hover:border-sand-300/30 hover:bg-surface-elevated group-data-[collapsed=true]/sidebar:justify-center group-data-[collapsed=true]/sidebar:border-transparent group-data-[collapsed=true]/sidebar:bg-transparent group-data-[collapsed=true]/sidebar:p-1.5 group-data-[collapsed=true]/sidebar:hover:border-white/[0.08] group-data-[collapsed=true]/sidebar:hover:bg-surface-hover"
      >
        <AccountAvatar
          account={account}
          testId="account-avatar"
          className="flex h-9 w-9 shrink-0 items-center justify-center overflow-hidden rounded-full border border-white/[0.10] bg-sand-300/[0.12] font-display text-xs font-semibold text-sand-100"
        />
        <span className="min-w-0 flex-1 group-data-[collapsed=true]/sidebar:hidden">
          <span className="block truncate text-xs font-medium text-neutral-100">{account.name}</span>
          <span className="block truncate text-[11px] text-neutral-400">{account.email}</span>
          <span className="mt-0.5 block truncate text-[11px] font-medium text-sand-200/90">{account.planLabel}</span>
        </span>
        <CaretUpDown size={15} weight="bold" aria-hidden="true" className="shrink-0 text-neutral-500 group-data-[collapsed=true]/sidebar:hidden" />
        <span aria-hidden="true" className="pointer-events-none absolute left-full z-50 ml-3 hidden whitespace-nowrap rounded-md border border-white/[0.08] bg-surface-elevated px-2.5 py-1 text-xs font-medium text-neutral-100 opacity-0 shadow-lg transition-opacity duration-150 ease-out group-hover/account:opacity-100 group-data-[collapsed=true]/sidebar:block">{labels.trigger}</span>
      </button>
    </div>
  );
}
