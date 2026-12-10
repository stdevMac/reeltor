'use client';

/**
 * The one paste-a-portal-link control. Used on /app/listings/new (the primary
 * create card), the listings empty state, the listing media tab, and the bulk
 * import page's single-listing fallback.
 *
 * Everything portal-specific lives on the server (ScraperRegistry); this
 * component only knows how to POST a URL, map the closed error set to copy, and
 * navigate to a caller-supplied destination with the resulting importId.
 */
import { useState, useTransition, type FormEvent, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { APP_EYEBROW } from '@/components/app-chrome';

export interface PortalLinkPasteLabels {
  title: string;
  description?: string;
  placeholder: string;
  submit: string;
  submitting: string;
  errors: {
    unsupportedSource: string;
    network: string;
    failed: string;
    empty: string;
    limitExceeded: string;
    upgradeCta: string;
    viewerReadOnly: string;
  };
}

interface ImportApiResponse {
  id?: string;
  // Import endpoints answer 'pending' | 'succeeded'; the public grader answers
  // with its own row status and returns 'ready' immediately on a cache hit.
  status?: 'succeeded' | 'failed' | 'pending' | 'ready';
  error?: string;
}

/** Statuses that mean "a result page exists for this id, go there". */
const NAVIGABLE_STATUSES = new Set<NonNullable<ImportApiResponse['status']>>([
  'pending',
  'succeeded',
  'ready',
]);

export interface PortalLinkPasteProps {
  locale: string;
  labels: PortalLinkPasteLabels;
  /**
   * Where to send the browser once the import row exists.
   * Must be a plain string template with `{id}` (e.g. `/en/grader/{id}`).
   * A function is intentionally not accepted: RSC pages cannot pass functions
   * to Client Components, and that pattern 500s public routes in production.
   */
  destinationHref: string;
  /** POST target. Defaults to the single-listing importer. */
  endpoint?: string;
  initialError?: string | null;
  /** Rendered under the form (next-steps hint, success hint, drop zone). */
  children?: ReactNode;
  /** 'card' draws the bordered panel; 'bare' lets a host surface own the chrome. */
  variant?: 'card' | 'bare';
}

/** Resolve a destinationHref template; `{id}` is required. */
export function resolveDestinationHref(template: string, id: string): string {
  if (!template.includes('{id}')) {
    throw new Error(
      'PortalLinkPaste destinationHref must include the "{id}" placeholder',
    );
  }
  return template.split('{id}').join(encodeURIComponent(id));
}

export function PortalLinkPaste({
  locale,
  labels,
  destinationHref,
  endpoint = '/api/listings/import-from-url',
  initialError,
  children,
  variant = 'card',
}: PortalLinkPasteProps) {
  const router = useRouter();
  const [url, setUrl] = useState('');
  const [error, setError] = useState<string | null>(initialError ?? null);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [transitionPending, startTransition] = useTransition();
  const pending = submitting || transitionPending;

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (pending) return;
    setError(null);
    setShowUpgrade(false);
    const trimmed = url.trim();
    if (!trimmed) {
      setError(labels.errors.empty);
      return;
    }
    let res: Response;
    setSubmitting(true);
    try {
      res = await fetch(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
    } catch {
      setSubmitting(false);
      setError(labels.errors.network);
      return;
    }
    if (!res.ok) {
      let body: ImportApiResponse = {};
      try {
        body = (await res.json()) as ImportApiResponse;
      } catch {
        // unreadable error body — fall through to the generic message
      }
      if (body.error === 'unsupported_source') setError(labels.errors.unsupportedSource);
      else if (body.error === 'import_limit_exceeded') {
        setError(labels.errors.limitExceeded);
        setShowUpgrade(true);
      } else if (body.error === 'viewer_read_only') setError(labels.errors.viewerReadOnly);
      else setError(labels.errors.network);
      setSubmitting(false);
      return;
    }
    let data: ImportApiResponse;
    try {
      data = (await res.json()) as ImportApiResponse;
    } catch {
      setSubmitting(false);
      setError(labels.errors.failed);
      return;
    }
    if (data.id && data.status && NAVIGABLE_STATUSES.has(data.status)) {
      const href = resolveDestinationHref(destinationHref, data.id);
      startTransition(() => router.replace(href));
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    setError(labels.errors.failed);
  }

  const body = (
    <>
      <h2 className={`${APP_EYEBROW} text-sand-200`}>
        {labels.title}
      </h2>
      {labels.description && (
        <p className="mt-2 max-w-[60ch] text-[13px] leading-relaxed text-neutral-400">
          {labels.description}
        </p>
      )}
      <form onSubmit={onSubmit} className="mt-4 flex flex-col gap-2 sm:flex-row">
        <input
          type="url"
          name="importUrl"
          inputMode="url"
          aria-label={labels.title}
          placeholder={labels.placeholder}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          disabled={pending}
          className="flex-1 rounded-md border border-white/10 bg-white/[0.02] px-3 py-2 text-[14px] text-neutral-100 placeholder:text-neutral-500 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04]"
        />
        <button
          type="submit"
          disabled={pending}
          className="inline-flex items-center justify-center rounded-full bg-sand-200 px-5 py-2 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition active:scale-[0.98] hover:bg-sand-100 disabled:opacity-50"
        >
          {pending ? labels.submitting : labels.submit}
        </button>
      </form>
      {error && (
        <div role="alert" className="mt-3 rounded-md border surface-error px-3 py-2 text-[12.5px]">
          {error}
        </div>
      )}
      {children}
    </>
  );

  if (variant === 'bare') return <div>{body}</div>;
  return (
    <section className="rounded-lg border border-white/10 bg-white/[0.02] p-5">
      {body}
    </section>
  );
}
