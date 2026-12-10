'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { APP_EYEBROW } from '@/components/app-chrome';

// Track 6 — voice sample upload (Settings).
//
// Renders an additive "Voice" section in /app/settings. The full lifecycle:
//   1. User picks an .m4a/.mp3/.wav file (≤10 MB).
//   2. We POST /api/voice-sample/upload-url → presigned R2 PUT.
//   3. We PUT the file directly to R2.
//   4. We POST /api/voice-sample/process → server pulls the file, transcribes
//      via Gemini, summarizes into ~120 words, writes agent_profile.tone_summary.
//   5. We refresh the page so the new summary is visible on the next render.
//
// Behind the feature flag ENABLE_VOICE_TONE=1: the process route returns 503
// when the flag is off; we surface that as "feature disabled" copy.

interface Labels {
  label: string;
  hint: string;
  pick: string;
  uploading: string;
  processing: string;
  summaryLabel: string;
  summaryEmpty: string;
  disabled: string;
  errors: {
    tooLarge: string;
    unsupportedType: string;
    uploadFailed: string;
    processFailed: string;
    featureDisabled: string;
  };
}

const MAX_BYTES = 10 * 1024 * 1024;
const ALLOWED_EXT = /\.(m4a|mp3|wav)$/i;

type Phase = 'idle' | 'uploading' | 'processing';

export function VoiceUpload({
  initialSummary,
  labels,
  featureEnabled = true,
}: {
  initialSummary: string | null;
  labels: Labels;
  featureEnabled?: boolean;
}) {
  // Hooks must be called unconditionally — early-return below for the
  // feature-disabled branch goes after the hooks (lint regression gate).
  const router = useRouter();
  const [summary, setSummary] = useState<string | null>(initialSummary);
  const [phase, setPhase] = useState<Phase>('idle');
  const [err, setErr] = useState<string | null>(null);

  if (!featureEnabled) {
    return (
      <div>
        <div className={`block ${APP_EYEBROW} text-neutral-400`}>
          {labels.label}
        </div>
        <p
          className="mt-3 rounded-md border border-white/[0.06] bg-white/[0.015] px-3 py-3 font-mono text-[11.5px] text-neutral-400"
          role="status"
        >
          {labels.disabled}
        </p>
      </div>
    );
  }

  async function handlePick(file: File) {
    setErr(null);
    if (file.size > MAX_BYTES) {
      setErr(labels.errors.tooLarge);
      return;
    }
    if (!ALLOWED_EXT.test(file.name)) {
      setErr(labels.errors.unsupportedType);
      return;
    }

    setPhase('uploading');
    try {
      const presign = await fetch('/api/voice-sample/upload-url', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type || 'audio/mpeg',
          sizeBytes: file.size,
        }),
      });
      if (!presign.ok) {
        setErr(labels.errors.uploadFailed);
        return;
      }
      const { key, url, intentToken } = (await presign.json()) as {
        key: string;
        url: string;
        intentToken: string;
      };

      const put = await fetch(url, {
        method: 'PUT',
        headers: { 'content-type': file.type || 'audio/mpeg' },
        body: file,
      });
      if (!put.ok) {
        setErr(labels.errors.uploadFailed);
        return;
      }

      setPhase('processing');
      const process = await fetch('/api/voice-sample/process', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          key,
          contentType: file.type || 'audio/mpeg',
          intentToken,
        }),
      });
      if (process.status === 503) {
        setErr(labels.errors.featureDisabled);
        return;
      }
      if (!process.ok) {
        setErr(labels.errors.processFailed);
        return;
      }
      const result = (await process.json()) as { toneSummary: string };
      setSummary(result.toneSummary);
      router.refresh();
    } catch {
      setErr(labels.errors.processFailed);
    } finally {
      setPhase('idle');
    }
  }

  const busy = phase !== 'idle';
  const buttonLabel =
    phase === 'uploading'
      ? labels.uploading
      : phase === 'processing'
        ? labels.processing
        : labels.pick;

  return (
    <div>
      <div className={`block ${APP_EYEBROW} text-neutral-400`}>
        {labels.label}
      </div>
      <div className="mt-3 flex flex-col gap-3">
        <label className="inline-flex cursor-pointer items-center gap-2 self-start rounded-full border border-sand-300/40 bg-sand-300/[0.06] px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-sand-100 transition hover:bg-sand-300/[0.12]">
          <span>{buttonLabel}</span>
          <input
            type="file"
            accept=".m4a,.mp3,.wav,audio/mpeg,audio/mp4,audio/wav"
            className="sr-only"
            disabled={busy}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handlePick(f);
            }}
          />
        </label>

        <div className="rounded-md border border-white/[0.06] bg-white/[0.015] px-3 py-3">
          <div className={`${APP_EYEBROW} text-neutral-400`}>
            {labels.summaryLabel}
          </div>
          <div className="mt-1.5 whitespace-pre-wrap text-[13.5px] leading-relaxed text-neutral-200">
            {summary ?? (
              <span className="text-neutral-400">{labels.summaryEmpty}</span>
            )}
          </div>
        </div>

        {phase === 'processing' && (
          <p className="font-mono text-[11px] text-sand-200/80" role="status">
            {labels.processing}
          </p>
        )}
        {err && (
          <p className="font-mono text-[11px] text-rose-300" role="alert">
            {err}
          </p>
        )}
      </div>
      <p className="mt-2 max-w-[60ch] text-[12px] leading-relaxed text-neutral-400">
        {labels.hint}
      </p>
    </div>
  );
}
