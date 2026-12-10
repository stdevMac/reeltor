'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, CircleNotch, X } from '@phosphor-icons/react';
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
} from '@/components/app-chrome';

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
          <Check size={15} weight="bold" aria-hidden="true" className="text-emerald-400" />
        )}
        {isRunning && (
          <CircleNotch
            size={14}
            weight="bold"
            aria-hidden="true"
            className="animate-spin text-sand-200 motion-reduce:animate-none"
          />
        )}
        {isFailed && (
          <X size={15} weight="bold" aria-hidden="true" className="text-rose-400" />
        )}
        {isPending && (
          <span className="inline-block h-2 w-2 rounded-full bg-white/[0.12]" />
        )}
      </span>

      {/* Label */}
      <span
        className={`text-sm ${
          isDone
            ? 'text-neutral-300'
            : isRunning
              ? 'text-sand-100'
              : isFailed
                ? 'text-rose-300'
                : 'text-neutral-400'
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
        <h1 className="font-display text-2xl font-semibold leading-tight tracking-tight text-neutral-50 sm:text-3xl">
          {labels.title}
        </h1>
        {address && (
          <p className="mt-2 text-xs font-medium text-neutral-400">
            {address}
          </p>
        )}
      </div>

      {/* Progress card */}
      <div className={`mt-8 ${APP_CARD}`}>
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
          <p className="mt-5 text-center text-xs tabular-nums text-neutral-400">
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
          <p className="text-sm leading-relaxed text-amber-200/90">
            {labels.statusUnavailable}
          </p>
          <button
            type="button"
            onClick={() => router.refresh()}
            className={`${APP_BTN_SECONDARY} mt-3 border-amber-300/30 text-amber-100 hover:bg-amber-300/10`}
          >
            {labels.refresh}
          </button>
        </div>
      )}

      {/* Can-close reassurance */}
      {!isFailed && (
        <p className="mt-5 text-center text-sm leading-relaxed text-neutral-400">
          {labels.canClose}
        </p>
      )}

      {/* Failed state */}
      {isFailed && (
        <div className="mt-6 rounded-xl border border-rose-400/20 bg-rose-400/[0.04] p-5 text-center">
          <p className="text-sm font-medium text-rose-300">
            {labels.failed}
          </p>
          <p className="mt-2 text-sm text-rose-300/80">
            {errorMessages?.[errorDisplay ?? 'unknown'] ?? errorMessages?.unknown ?? error ?? ''}
          </p>
          {failedStepLabel && labels.failedAtStep && (
            <p className="mt-2 text-xs font-medium text-rose-300/70">
              {labels.failedAtStep.replace('{step}', failedStepLabel)}
            </p>
          )}
          <p className="mt-3 text-sm text-neutral-400">{labels.refunded}</p>
          <button
            type="button"
            onClick={() => router.back()}
            className={`${APP_BTN_PRIMARY} mt-4`}
          >
            {labels.tryAgain}
          </button>
        </div>
      )}
    </div>
  );
}
