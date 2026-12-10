'use client';

/**
 * Bulk import from an agency profile URL: POST the profile, then poll the
 * batch until every URL has settled.
 *
 * Portal-agnostic: the only portal knowledge on this screen is the string the
 * server sends back. Failure copy comes from the same closed taxonomy the
 * single-listing paste uses, so an agent sees one vocabulary either way.
 */
import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';

export interface BulkImportLabels {
  placeholder: string;
  submit: string;
  submitting: string;
  state: Record<'pending' | 'expanding' | 'queued' | 'failed', string>;
  /** "{queued} queued, {skipped} skipped of {requested} found" */
  summary: string;
  itemStatus: Record<
    'queued' | 'done' | 'skipped_cap' | 'skipped_duplicate',
    string
  >;
  batchFailure: { unsupported_profile_source: string; unknown: string };
  capNotice: string;
  upgradeCta: string;
  errors: {
    empty: string;
    network: string;
    limitExceeded: string;
    rateLimited: string;
    viewerReadOnly: string;
    failed: string;
  };
  /** listings.import.error.reason.* from Task 3, keyed by ScrapeFailureCode. */
  reasons: Record<string, string>;
}

interface BatchItem {
  url: string;
  status: string;
  importStatus: string | null;
  failureCode: string | null;
}

interface BatchStatus {
  status: string | null;
  requestedCount?: number;
  queuedCount?: number;
  skippedCount?: number;
  failureCode?: string | null;
  items: BatchItem[];
}

const POLL_MS = 4000;
const MAX_POLLS = 90; // about six minutes, then the agent can reload.

export function BulkImportForm({
  locale,
  labels,
}: {
  locale: string;
  labels: BulkImportLabels;
}) {
  const [url, setUrl] = useState('');
  const [batchId, setBatchId] = useState<string | null>(null);
  const [batch, setBatch] = useState<BatchStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showUpgrade, setShowUpgrade] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const polls = useRef(0);

  useEffect(() => {
    if (!batchId) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function tick() {
      polls.current += 1;
      try {
        const res = await fetch(
          `/api/listings/import-from-profile/${batchId}`,
        );
        const data = (await res.json()) as BatchStatus;
        if (cancelled) return;
        setBatch(data);
        const settled =
          data.status === 'failed' ||
          (data.status === 'queued' &&
            data.items.every((i) => i.importStatus !== 'pending'));
        if (!settled && polls.current < MAX_POLLS) {
          timer = setTimeout(tick, POLL_MS);
        }
      } catch {
        if (!cancelled && polls.current < MAX_POLLS) {
          timer = setTimeout(tick, POLL_MS);
        }
      }
    }
    void tick();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [batchId]);

  async function onSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (submitting) return;
    setError(null);
    setShowUpgrade(false);
    const trimmed = url.trim();
    if (!trimmed) {
      setError(labels.errors.empty);
      return;
    }
    setSubmitting(true);
    let res: Response;
    try {
      res = await fetch('/api/listings/import-from-profile', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ url: trimmed }),
      });
    } catch {
      setSubmitting(false);
      setError(labels.errors.network);
      return;
    }
    setSubmitting(false);
    if (!res.ok) {
      let body: { id?: string; error?: string } = {};
      try {
        body = (await res.json()) as { id?: string; error?: string };
      } catch {
        // unreadable body, fall through to the generic message
      }
      if (body.error === 'unsupported_profile_source') {
        setError(labels.batchFailure.unsupported_profile_source);
      } else if (body.error === 'import_limit_exceeded') {
        setError(labels.errors.limitExceeded);
        setShowUpgrade(true);
      } else if (body.error === 'rate_limited') {
        setError(labels.errors.rateLimited);
      } else if (body.error === 'viewer_read_only') {
        setError(labels.errors.viewerReadOnly);
      } else {
        setError(labels.errors.failed);
      }
      return;
    }
    const data = (await res.json()) as { id?: string };
    if (!data.id) {
      setError(labels.errors.failed);
      return;
    }
    polls.current = 0;
    setBatch(null);
    setBatchId(data.id);
  }

  const stateLabel =
    batch?.status && batch.status in labels.state
      ? labels.state[batch.status as keyof BulkImportLabels['state']]
      : null;
  const capHit = (batch?.items ?? []).some((i) => i.status === 'skipped_cap');

  return (
    <div className="space-y-4">
      <form onSubmit={onSubmit} className="flex flex-col gap-2 sm:flex-row">
        <input
          type="url"
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          aria-label={labels.submit}
          placeholder={labels.placeholder}
          className="flex-1 rounded-xl border border-neutral-800 bg-neutral-950 px-3 py-2 text-[14px] text-neutral-100"
        />
        <button
          type="submit"
          disabled={submitting}
          className="rounded-full bg-sand-200 px-4 py-2 text-[13.5px] font-medium text-neutral-950 disabled:opacity-60"
        >
          {submitting ? labels.submitting : labels.submit}
        </button>
      </form>

      {error ? (
        <p role="alert" className="text-[13px] text-red-300">
          {error}
        </p>
      ) : null}

      {batch ? (
        <div className="space-y-3">
          {stateLabel ? (
            <p className="text-[13px] text-neutral-400">{stateLabel}</p>
          ) : null}

          {batch.status === 'failed' ? (
            <p role="alert" className="text-[13px] text-red-300">
              {batch.failureCode === 'unsupported_profile_source'
                ? labels.batchFailure.unsupported_profile_source
                : (labels.reasons[batch.failureCode ?? 'unknown'] ??
                  labels.batchFailure.unknown)}
            </p>
          ) : null}

          {batch.status === 'queued' ? (
            <p className="text-[13px] text-neutral-300">
              {labels.summary
                .replace('{queued}', String(batch.queuedCount ?? 0))
                .replace('{skipped}', String(batch.skippedCount ?? 0))
                .replace('{requested}', String(batch.requestedCount ?? 0))}
            </p>
          ) : null}

          {capHit ? (
            <p className="text-[13px] text-neutral-300">
              {labels.capNotice}
            </p>
          ) : null}

          <ul className="divide-y divide-neutral-900 rounded-xl border border-neutral-900">
            {batch.items.map((item) => (
              <li
                key={item.url}
                className="flex flex-col gap-1 px-3 py-2 text-[13px] sm:flex-row sm:items-center sm:justify-between"
              >
                <span className="truncate text-neutral-300">{item.url}</span>
                <span className="text-neutral-400">
                  {item.importStatus === 'failed'
                    ? (labels.reasons[item.failureCode ?? 'unknown'] ??
                      labels.reasons.unknown)
                    : item.status === 'queued'
                      ? item.importStatus === 'succeeded'
                        ? labels.itemStatus.done
                        : labels.itemStatus.queued
                      : (labels.itemStatus[
                          item.status as 'skipped_cap' | 'skipped_duplicate'
                        ] ?? item.status)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
