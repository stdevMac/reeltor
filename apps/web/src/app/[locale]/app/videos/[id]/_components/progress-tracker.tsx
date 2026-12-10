'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

/* ------------------------------------------------------------------ */
/*  Types                                                              */
/* ------------------------------------------------------------------ */

interface StepState {
  step: string;
  status: string;
  startedAt: string | null;
  completedAt: string | null;
  error: string | null;
}

interface ProgressTrackerProps {
  videoId: string;
  address: string;
  initialStatus: string;
  initialSteps: StepState[];
  error: string | null;
  errorDisplay?: string | null;
  errorMessages?: Record<string, string>;
  labels: Record<string, string>;
}

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const STEP_ORDER = [
  'ingest',
  'clips',
  'voiceover',
  'overlay',
  'closing',
  'assemble',
  'upload',
] as const;

const POLL_INTERVAL_MS = 3_000;

// Rough per-step estimate in minutes (for the remaining-time display)
const STEP_MINUTES: Record<string, number> = {
  ingest: 0.5,
  clips: 3,
  voiceover: 1,
  overlay: 0.5,
  closing: 0.5,
  assemble: 1,
  upload: 0.5,
};

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function estimateRemainingMinutes(steps: StepState[]): number {
  let remaining = 0;
  for (const s of STEP_ORDER) {
    const found = steps.find((st) => st.step === s);
    if (!found || found.status === 'pending' || found.status === 'running') {
      remaining += STEP_MINUTES[s] ?? 0.5;
    }
  }
  return Math.max(1, Math.round(remaining));
}

/* ------------------------------------------------------------------ */
/*  Step row                                                           */
/* ------------------------------------------------------------------ */

function StepRow({
  step,
  status,
  labels,
}: {
  step: string;
  status: string;
  labels: Record<string, string>;
}) {
  const isDone = status === 'done';
  const isRunning = status === 'running';
  const isFailed = status === 'failed';
  const isPending = !isDone && !isRunning && !isFailed;

  // Pending must not reuse "Done" copy (looks like success). Failed steps
  // prefer a dedicated key when present, else the running label without the
  // ellipsis so the rose X sits next to a non-success phrase.
  const runningLabel = labels[`${step}Running`] ?? step;
  const label = isDone
    ? (labels[`${step}Done`] ?? step)
    : isRunning
      ? runningLabel
      : isFailed
        ? (labels[`${step}Failed`] ??
          (runningLabel.replace(/…|\.\.\.$/u, '').trim() || runningLabel))
        : (labels[`${step}Pending`] ?? runningLabel);

  return (
    <li className="flex items-center gap-3 py-2">
      {/* Status indicator */}
      <span className="flex h-5 w-5 shrink-0 items-center justify-center">
        {isDone && (
          <svg
            className="h-4 w-4 text-emerald-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M5 13l4 4L19 7"
            />
          </svg>
        )}
        {isRunning && (
          <span className="inline-block h-2.5 w-2.5 animate-pulse rounded-full bg-sand-200" />
        )}
        {isFailed && (
          <svg
            className="h-4 w-4 text-rose-400"
            fill="none"
            viewBox="0 0 24 24"
            stroke="currentColor"
            strokeWidth={2.5}
          >
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              d="M6 18L18 6M6 6l12 12"
            />
          </svg>
        )}
        {isPending && (
          <span className="inline-block h-2 w-2 rounded-full bg-white/[0.12]" />
        )}
      </span>

      {/* Label */}
      <span
        className={`text-[13.5px] ${
          isDone
            ? 'text-neutral-300'
            : isRunning
              ? 'text-sand-100'
              : isFailed
                ? 'text-rose-300'
                : 'text-neutral-500'
        }`}
      >
        {label ?? step}
      </span>
    </li>
  );
}

/* ------------------------------------------------------------------ */
/*  ProgressTracker                                                    */
/* ------------------------------------------------------------------ */

export function ProgressTracker({
  videoId,
  address,
  initialStatus,
  initialSteps,
  error: initialError,
  errorDisplay: initialErrorDisplay,
  errorMessages,
  labels,
}: ProgressTrackerProps) {
  const router = useRouter();
  const [status, setStatus] = useState(initialStatus);
  const [steps, setSteps] = useState<StepState[]>(initialSteps);
  const [error, setError] = useState<string | null>(initialError);
  const [errorDisplay, setErrorDisplay] = useState<string | null>(initialErrorDisplay ?? null);
  // After STALE_AFTER_FAILURES consecutive failed polls, surface a "status
  // unavailable" banner instead of spinning forever — the job may well still
  // be running server-side, so polling continues and the banner clears itself
  // on the next successful poll.
  const [statusStale, setStatusStale] = useState(false);
  const pollFailuresRef = useRef(0);
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    // Don't poll if already terminal
    if (status === 'ready' || status === 'failed') return;

    const STALE_AFTER_FAILURES = 3;
    function recordPollFailure() {
      pollFailuresRef.current += 1;
      if (pollFailuresRef.current >= STALE_AFTER_FAILURES) setStatusStale(true);
    }

    async function poll() {
      try {
        const res = await fetch(`/api/videos/${videoId}`);
        if (!res.ok) {
          recordPollFailure();
          return;
        }
        pollFailuresRef.current = 0;
        setStatusStale(false);
        const data = (await res.json()) as {
          video: { status: string; error: string | null; errorDisplay?: string | null };
          steps: StepState[];
        };

        setSteps(
          data.steps.map((s) => ({
            step: s.step,
            status: s.status,
            startedAt: s.startedAt ?? null,
            completedAt: s.completedAt ?? null,
            error: s.error ?? null,
          })),
        );
        setStatus(data.video.status);
        setError(data.video.error);
        setErrorDisplay(data.video.errorDisplay ?? null);

        if (data.video.status === 'ready') {
          // Server component will re-render with VideoResult
          router.refresh();
        }
      } catch {
        // Network error — keep retrying, but count it so repeated failures
        // surface the stale-status banner instead of an infinite spinner.
        recordPollFailure();
      }
    }

    intervalRef.current = setInterval(poll, POLL_INTERVAL_MS);
    return () => {
      if (intervalRef.current) clearInterval(intervalRef.current);
    };
  }, [videoId, status, router]);

  const isFailed = status === 'failed';
  const remaining = estimateRemainingMinutes(steps);
  // Name the step that failed so the agent knows where in the pipeline it
  // broke (the human explanation comes from errorMessages below).
  const failedStep = isFailed ? steps.find((s) => s.status === 'failed') : undefined;
  const failedStepLabel = failedStep
    ? (labels[`${failedStep.step}Running`] ?? failedStep.step).replace(/(\.{3}|…)$/, '')
    : null;

  return (
    <div className="mx-auto max-w-lg py-12">
      {/* Header */}
      <div className="text-center">
        <h1 className="font-display text-[28px] font-semibold leading-[1.1] tracking-tighter text-neutral-50">
          {labels.title}
        </h1>
        {address && (
          <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-400">
            {address}
          </p>
        )}
      </div>

      {/* Progress card */}
      <div className="mt-8 rounded-xl border border-white/[0.06] bg-white/[0.02] p-6">
        <ul aria-live="polite" className="space-y-0.5">
          {STEP_ORDER.map((stepName) => {
            const found = steps.find((s) => s.step === stepName);
            return (
              <StepRow
                key={stepName}
                step={stepName}
                status={found?.status ?? 'pending'}
                labels={labels}
              />
            );
          })}
        </ul>

        {/* Estimated remaining */}
        {!isFailed && (
          <p className="mt-5 text-center text-[12.5px] text-neutral-500">
            {labels.estimatedRemaining?.replace(
              '{minutes}',
              String(remaining),
            )}
          </p>
        )}
      </div>

      {/* Stale status — repeated poll failures (network / server hiccup) */}
      {!isFailed && statusStale && (
        <div
          role="status"
          className="mt-5 rounded-xl border border-amber-300/20 bg-amber-300/[0.05] p-4 text-center"
        >
          <p className="text-[13px] leading-relaxed text-amber-200/90">
            {labels.statusUnavailable}
          </p>
          <button
            type="button"
            onClick={() => router.refresh()}
            className="mt-3 inline-flex items-center rounded-full border border-amber-300/30 px-4 py-1.5 text-[12.5px] font-medium text-amber-100 transition hover:bg-amber-300/10"
          >
            {labels.refresh}
          </button>
        </div>
      )}

      {/* Can-close reassurance */}
      {!isFailed && (
        <p className="mt-5 text-center text-[13px] leading-relaxed text-neutral-400">
          {labels.canClose}
        </p>
      )}

      {/* Failed state */}
      {isFailed && (
        <div className="mt-6 rounded-xl border border-rose-400/20 bg-rose-400/[0.04] p-5 text-center">
          <p className="text-[14px] font-medium text-rose-300">
            {labels.failed}
          </p>
          <p className="mt-2 text-[13px] text-rose-300/80">
            {errorMessages?.[errorDisplay ?? 'unknown'] ?? errorMessages?.unknown ?? error ?? ''}
          </p>
          {failedStepLabel && labels.failedAtStep && (
            <p className="mt-2 font-mono text-[11px] uppercase tracking-[0.14em] text-rose-300/60">
              {labels.failedAtStep.replace('{step}', failedStepLabel)}
            </p>
          )}
          <p className="mt-3 text-[13px] text-neutral-400">{labels.refunded}</p>
          <button
            type="button"
            onClick={() => router.back()}
            className="mt-4 inline-flex items-center gap-2 rounded-full bg-sand-200 px-5 py-2.5 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition hover:bg-sand-100 active:scale-[0.98]"
          >
            {labels.tryAgain}
          </button>
        </div>
      )}
    </div>
  );
}
