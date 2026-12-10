'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import * as Sentry from '@sentry/nextjs';

export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const params = useParams<{ locale?: string }>();
  const locale = params?.locale ?? 'en';
  const t = useTranslations('appError');

  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <main className="grid min-h-[60vh] place-items-center px-6 py-20">
      <div className="max-w-[58ch] text-center">
        <div className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-sand-200">
          {t('label')}
        </div>
        <h1 className="mt-6 font-display text-[34px] font-semibold leading-[1.1] tracking-tighter text-neutral-50 md:text-[44px]">
          {t('title')}
        </h1>
        <p className="mx-auto mt-5 max-w-[48ch] text-[15px] leading-relaxed text-neutral-400">
          {t('body')}
        </p>
        {error.digest && (
          // Same id Sentry stores with the event, so support can find the trace
          // from a screenshot without asking for a reproduction.
          <p className="mt-4 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-500">
            {t('reference', { id: error.digest })}
          </p>
        )}
        <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={reset}
            className="inline-flex min-h-11 items-center rounded-full bg-sand-200 px-5 py-2.5 text-[14px] font-medium text-neutral-950 transition hover:bg-sand-100 active:scale-[0.98]"
          >
            {t('retryCta')}
          </button>
          <Link
            href={`/${locale}/app`}
            className="inline-flex min-h-11 items-center rounded-full border border-white/15 bg-white/[0.02] px-5 py-2.5 text-[14px] font-medium text-neutral-100 transition hover:border-white/25 hover:bg-white/[0.04]"
          >
            {t('dashboardCta')}
          </Link>
        </div>
      </div>
    </main>
  );
}
