'use client';

import { useState, useTransition } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ClipboardText } from '@phosphor-icons/react';
import {
  APP_BADGE,
  APP_BTN_PRIMARY,
  APP_CARD,
  APP_INPUT,
} from '@/components/app-chrome';

export function ImportFromText({ locale }: { locale: string }) {
  const router = useRouter();
  const t = useTranslations('imports');
  const [text, setText] = useState('');
  const [sending, setPending] = useState(false);
  // The page stays the same one, so this ends when the filled form is there.
  const [opening, startOpening] = useTransition();
  const pending = sending || opening;
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const trimmed = text.trim();
    if (trimmed.length < 10) {
      setError(t('pasteText.emptyError'));
      return;
    }
    setError(null);
    setPending(true);
    try {
      const normalizedLocale =
        locale === 'es-AR' || locale === 'pt-BR' || locale === 'en' ? locale : 'en';
      const res = await fetch('/api/listings/import-text', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: trimmed, locale: normalizedLocale }),
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { error?: string };
        setError(
          data.error === 'viewer_read_only'
            ? t('pasteText.viewerReadOnlyError')
            : t('pasteText.failedError'),
        );
        setPending(false);
        return;
      }
      const data = (await res.json()) as { id: string };
      setPending(false);
      startOpening(() => {
        router.replace(`/${locale}/app/listings/new?importId=${encodeURIComponent(data.id)}#listing-form`);
        router.refresh();
      });
    } catch {
      setError(t('pasteText.networkError'));
      setPending(false);
    }
  }

  return (
    <section
      data-testid="import-from-text-panel"
      className={APP_CARD}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-medium text-neutral-100">
          <ClipboardText size={17} className="text-sand-200" aria-hidden="true" />
          {t('pasteText.title')}
        </h2>
        <span className={`${APP_BADGE} border-emerald-400/30 bg-emerald-400/10 text-emerald-200`}>
          {t('pasteText.badge')}
        </span>
      </div>
      <p className="mt-2 max-w-[62ch] text-sm leading-relaxed text-neutral-400">
        {t('pasteText.subtitle')}
      </p>
      <form method="post" onSubmit={handleSubmit} className="mt-4 space-y-3">
        <textarea
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={pending}
          aria-label={t('pasteText.title')}
          placeholder={t('pasteText.placeholder')}
          className={`${APP_INPUT} resize-y p-3 leading-relaxed`}
        />
        {error && (
          <p role="alert" className="rounded-lg border surface-error px-3 py-2 text-xs">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={pending || text.trim().length < 10}
            className={APP_BTN_PRIMARY}
          >
            {pending ? t('pasteText.submitting') : t('pasteText.submit')}
          </button>
        </div>
      </form>
    </section>
  );
}
