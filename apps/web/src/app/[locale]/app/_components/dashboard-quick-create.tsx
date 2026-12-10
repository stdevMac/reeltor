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

export interface QuickCreateLabels {
  eyebrow: string;
  placeholder: string;
  submit: string;
  submitting: string;
  manualCue: string;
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
  const [pending, startTransition] = useTransition();
  const manualHref = `/${locale}/app/listings/new`;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setError(null);
    const trimmed = url.trim();
    if (!trimmed) {
      setError(labels.errors.empty);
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
      return;
    }
    if (!res.ok) {
      let body: ImportApiResponse = {};
      try {
        body = (await res.json()) as ImportApiResponse;
      } catch {
        // ignore parse error — fall through to the generic network message
      }
      setError(
        body.error === 'unsupported_source'
          ? labels.errors.unsupportedSource
          : labels.errors.network,
      );
      return;
    }
    let data: ImportApiResponse;
    try {
      data = (await res.json()) as ImportApiResponse;
    } catch {
      // 2xx but an unreadable body — treat as a failed import rather than
      // throwing an unhandled rejection out of the submit handler.
      setError(labels.errors.failed);
      return;
    }
    if (data.id && (data.status === 'pending' || data.status === 'succeeded')) {
      startTransition(() => {
        router.push(`/${locale}/app/listings/new?importId=${data.id}`);
      });
      return;
    }
    setError(labels.errors.failed);
  }

  return (
    <div className="rounded-[18px] border border-white/[0.06] bg-white/[0.015] p-4 md:p-5">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-[13px] font-semibold text-neutral-100">
          {labels.eyebrow}
        </h3>
        <a
          href={manualHref}
          className="-my-1.5 inline-flex min-h-8 items-center text-[12.5px] font-medium text-neutral-400 transition hover:text-sand-100"
        >
          {labels.manualCue}
        </a>
      </div>
      <form onSubmit={onSubmit} className="mt-3 flex flex-col gap-2 sm:flex-row">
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
          className="flex-1 rounded-full border border-white/10 bg-white/[0.02] px-4 py-2.5 text-[14px] text-neutral-100 placeholder:text-neutral-500 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04] disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={pending}
          className="inline-flex items-center justify-center gap-1.5 rounded-full bg-sand-200 px-5 py-2.5 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100 disabled:opacity-50"
        >
          {pending ? labels.submitting : labels.submit}
          {!pending && <ArrowRight size={14} weight="bold" aria-hidden="true" />}
        </button>
      </form>
      {error && (
        <div
          role="alert"
          className="mt-3 rounded-md border surface-error px-3 py-2 text-[12.5px]"
        >
          {error}
        </div>
      )}
    </div>
  );
}
