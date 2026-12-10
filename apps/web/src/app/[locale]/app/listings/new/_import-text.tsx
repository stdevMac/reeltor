'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ClipboardText } from '@phosphor-icons/react';

export function ImportFromText({ locale }: { locale: string }) {
  const router = useRouter();
  const t = useTranslations('imports');
  const [text, setText] = useState('');
  const [pending, setPending] = useState(false);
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
      router.replace(`/${locale}/app/listings/new?importId=${encodeURIComponent(data.id)}#listing-form`);
      router.refresh();
    } catch {
      setError(t('pasteText.networkError'));
      setPending(false);
    }
  }

  return (
    <section
      data-testid="import-from-text-panel"
      className="rounded-lg border border-white/10 bg-white/[0.02] p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-[15px] font-medium text-neutral-100">
          <ClipboardText size={17} className="text-sand-200" />
          {t('pasteText.title')}
        </h2>
        <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2.5 py-0.5 font-mono text-[10px] uppercase tracking-[0.12em] text-emerald-200">
          {t('pasteText.badge')}
        </span>
      </div>
      <p className="mt-2 max-w-[62ch] text-[13px] leading-relaxed text-neutral-400">
        {t('pasteText.subtitle')}
      </p>
      <form onSubmit={handleSubmit} className="mt-4 space-y-3">
        <textarea
          rows={5}
          value={text}
          onChange={(e) => setText(e.target.value)}
          disabled={pending}
          aria-label={t('pasteText.title')}
          placeholder={t('pasteText.placeholder')}
          className="w-full resize-y rounded-md border border-white/10 bg-white/[0.02] p-3 text-[13.5px] leading-relaxed text-neutral-100 placeholder:text-neutral-500 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04]"
        />
        {error && (
          <p role="alert" className="rounded-md border surface-error px-3 py-2 text-[12.5px]">
            {error}
          </p>
        )}
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={pending || text.trim().length < 10}
            className="inline-flex items-center justify-center rounded-full bg-sand-200 px-5 py-2 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition hover:bg-sand-100 active:scale-[0.98] disabled:opacity-50"
          >
            {pending ? t('pasteText.submitting') : t('pasteText.submit')}
          </button>
        </div>
      </form>
    </section>
  );
}
