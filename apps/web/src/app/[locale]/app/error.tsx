'use client';

import { useEffect } from 'react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useParams } from 'next/navigation';
import * as Sentry from '@sentry/nextjs';
import { APP_BTN_PRIMARY, APP_BTN_SECONDARY, APP_EYEBROW } from '@/components/app-chrome';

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
        <div className={`${APP_EYEBROW} text-sand-200`}>
          {t('label')}
        </div>
        <h1 className="mt-6 font-display text-3xl font-semibold leading-[1.1] tracking-tighter text-neutral-50 md:text-4xl">
          {t('title')}
        </h1>
        <p className="mx-auto mt-5 max-w-[48ch] text-base leading-relaxed text-neutral-400">
          {t('body')}
        </p>
        {error.digest && (
          // Same id Sentry stores with the event, so support can find the trace
          // from a screenshot without asking for a reproduction.
          <p className="mt-4 font-mono text-xs tabular-nums text-neutral-400">
            {t('reference', { id: error.digest })}
          </p>
        )}
        <div className="mt-10 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={reset}
            className={APP_BTN_PRIMARY}
          >
            {t('retryCta')}
          </button>
          <Link
            href={`/${locale}/app`}
            className={APP_BTN_SECONDARY}
          >
            {t('dashboardCta')}
          </Link>
        </div>
      </div>
    </main>
  );
}
