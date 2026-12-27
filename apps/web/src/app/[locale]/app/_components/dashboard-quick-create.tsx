'use client';

/**
 * Inline "quick create" import bar for the dashboard.
 *
 * Pulls the dominant listing-creation path (paste a Zonaprop / Bayut link) onto
 * the home screen so an agent can start a listing without first navigating to
 * /app/listings/new. Same contract as the new-listing page's
 * `ImportFromUrlField`: POST /api/listings/import-from-url, then hand off to
 * /app/listings/new?importId=<id> where the existing poller + form take over.
 * Kept as its own compact component (not a shared one) so the new-listing page
 * is untouched.
 */
import { useState, useTransition, type FormEvent } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight } from '@phosphor-icons/react';
import { APP_BTN_PRIMARY, APP_INPUT } from '@/components/app-chrome';

export interface QuickCreateLabels {
  eyebrow: string;
  placeholder: string;
  submit: string;
  submitting: string;
  manualCue: string;
  pasteTextCue?: string;
  errors: {
    unsupportedSource: string;
    network: string;
    failed: string;
    empty: string;
  };
}

interface ImportApiResponse {
  id?: string;
  status?: 'succeeded' | 'failed' | 'pending';
  error?: string;
}

export function DashboardQuickCreate({
  locale,
  labels,
}: {
  locale: string;
  labels: QuickCreateLabels;
}) {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<'unsupported_source' | 'other' | null>(null);
  const [pending, startTransition] = useTransition();
  const manualHref = `/${locale}/app/listings/new`;
  const pasteTextHref = `/${locale}/app/listings/new?tab=text`;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    setErrorKind(null);
    const trimmed = url.trim();
    if (!trimmed) {
      setError(labels.errors.empty);
      setErrorKind('other');
      return;
    }
    let res: Response;
    try {
      res = await fetch('/api/listings/import-from-url', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
    } catch {
      setError(labels.errors.network);
      setErrorKind('other');
      return;
    }
    if (!res.ok) {
      let body: ImportApiResponse = {};
      try {
        body = (await res.json()) as ImportApiResponse;
      } catch {
        // ignore parse error — fall through to the generic network message
      }
      if (body.error === 'unsupported_source') {
        setError(labels.errors.unsupportedSource);
        setErrorKind('unsupported_source');
      } else {
        setError(labels.errors.network);
        setErrorKind('other');
      }
      return;
    }
    let data: ImportApiResponse;
    try {
      data = (await res.json()) as ImportApiResponse;
    } catch {
      // 2xx but an unreadable body — treat as a failed import rather than
      // throwing an unhandled rejection out of the submit handler.
      setError(labels.errors.failed);
      setErrorKind('other');
      return;
    }
    if (data.id && (data.status === 'pending' || data.status === 'succeeded')) {
      startTransition(() => {
        router.push(`/${locale}/app/listings/new?importId=${data.id}`);
      });
      return;
    }
    setError(labels.errors.failed);
    setErrorKind('other');
  }

  return (
    <div className="rounded-2xl border border-white/[0.08] bg-surface p-4 md:p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold text-neutral-100">
          {labels.eyebrow}
        </h3>
        <div className="flex flex-wrap items-center gap-3">
          <a
            href={pasteTextHref}
            className="-my-1.5 inline-flex min-h-8 items-center rounded-md px-1 text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
          >
            {labels.pasteTextCue ?? 'Or paste listing text'}
          </a>
          <a
            href={manualHref}
            className="-my-1.5 inline-flex min-h-8 items-center rounded-md px-1 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
          >
            {labels.manualCue}
          </a>
        </div>
      </div>
      <form method="post" onSubmit={onSubmit} className="mt-3 flex flex-col gap-2 sm:flex-row">
        <input
          type="url"
          name="quickImportUrl"
          inputMode="url"
          autoComplete="off"
          placeholder={labels.placeholder}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={pending}
          aria-label={labels.placeholder}
          className={`${APP_INPUT} flex-1`}
        />
        <button
          type="submit"
          disabled={pending}
          className={`${APP_BTN_PRIMARY} shrink-0`}
        >
          {pending ? labels.submitting : labels.submit}
          {!pending && <ArrowRight size={14} weight="bold" aria-hidden="true" />}
        </button>
      </form>
      {error && (
        <div
          role="alert"
          className="mt-3 rounded-lg border surface-error px-3 py-2 text-xs"
        >
          <span>{error}</span>
          {errorKind === 'unsupported_source' && (
            <>
              {' '}
              <a
                href={pasteTextHref}
                className="font-medium underline underline-offset-2 hover:text-sand-100"
              >
                {labels.pasteTextCue ?? 'Or paste listing text'}
              </a>
            </>
          )}
        </div>
      )}
    </div>
  );
}
