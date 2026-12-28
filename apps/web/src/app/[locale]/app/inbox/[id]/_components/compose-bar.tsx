'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Microphone,
  PaperPlaneTilt,
  Paperclip,
  Stop,
  X,
} from '@phosphor-icons/react';

export interface ComposeBarLabels {
  placeholder: string;
  send: string;
  sending: string;
  notPaired: string;
  notPairedLink: string;
  optedOut: string;
  aiPausedToast: string;
  sendFailed: string;
  channelOff: string;
  outsideWindow: string;
  needsTemplate: string;
  attach: string;
  record: string;
  recording: string;
  stopRecording: string;
  removeAttachment: string;
  uploadFailed: string;
  micDenied: string;
  voiceNote: string;
  readOnlyWeb: string;
  viewerReadOnly: string;
  webChatBanner?: string;
  telegramBanner?: string;
}

interface ComposeBarProps {
  conversationId: string;
  isPaired: boolean;
  isOptedOut: boolean;
  /** @deprecated Kept optional for backwards-compat; web chat is now 2-way! */
  isWebAnonymous?: boolean;
  channel?: 'web' | 'telegram' | 'whatsapp';
  locale: string;
  labels: ComposeBarLabels;
}

interface PendingAttachment {
  kind: 'image' | 'audio';
  key: string;
  mimeType: string;
  previewUrl: string;
  name: string;
}

export function ComposeBar({
  conversationId,
  isPaired,
  isOptedOut,
  isWebAnonymous = false,
  channel,
  locale,
  labels,
}: ComposeBarProps) {
  const effectiveChannel: 'web' | 'telegram' | 'whatsapp' =
    channel ?? (isWebAnonymous ? 'web' : 'whatsapp');
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [recording, setRecording] = useState(false);
  const [pending, setPending] = useState<PendingAttachment | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showAiPaused, setShowAiPaused] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const router = useRouter();

  // Auto-dismiss the AI-paused toast after 6 seconds
  useEffect(() => {
    if (!showAiPaused) return;
    const t = setTimeout(() => setShowAiPaused(false), 6000);
    return () => clearTimeout(t);
  }, [showAiPaused]);

  // 5-second polling when focused
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | null = null;

    const start = () => {
      if (interval) return;
      interval = setInterval(() => {
        router.refresh();
      }, 5000);
    };
    const stop = () => {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
    };

    const onFocus = () => start();
    const onBlur = () => stop();

    if (document.hasFocus()) start();
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);

    return () => {
      stop();
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [router]);

  // Revoke any in-flight object URL on unmount so we don't leak blob handles.
  useEffect(() => {
    return () => {
      if (pending) URL.revokeObjectURL(pending.previewUrl);
    };
    // We intentionally read the latest `pending` only on unmount; clearing it
    // explicitly (clearPending) handles the mid-session revoke.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Leaving the thread mid-recording must release the microphone and drop the
  // take instead of uploading it from an unmounted composer.
  useEffect(() => {
    return () => {
      const recorder = recorderRef.current;
      if (!recorder) return;
      recorderRef.current = null;
      recorder.onstop = null;
      if (recorder.state !== 'inactive') recorder.stop();
      recorder.stream.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const clearPending = useCallback(() => {
    setPending((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
  }, []);

  // Presign + PUT the blob to R2, then stage it as the pending attachment.
  const uploadAndAttach = useCallback(
    async (file: Blob, filename: string, kind: 'image' | 'audio') => {
      setError(null);
      setUploading(true);
      try {
        const presignRes = await fetch('/api/upload-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ filename, contentType: file.type, sizeBytes: file.size }),
        });
        if (!presignRes.ok) {
          setError(labels.uploadFailed);
          return;
        }
        const { key, url } = (await presignRes.json()) as {
          key: string;
          url: string;
        };

        // PUT the blob to the presigned R2 URL. In dev the presigner returns a
        // /api/dev-asset placeholder that won't accept a PUT — that surfaces as
        // an upload error here (acceptable dev limitation).
        const putRes = await fetch(url, {
          method: 'PUT',
          headers: { 'Content-Type': file.type },
          body: file,
        });
        if (!putRes.ok) {
          setError(labels.uploadFailed);
          return;
        }

        clearPending();
        setPending({
          kind,
          key,
          mimeType: file.type,
          previewUrl: URL.createObjectURL(file),
          name: filename,
        });
      } catch {
        setError(labels.uploadFailed);
      } finally {
        setUploading(false);
      }
    },
    [labels.uploadFailed, clearPending],
  );

  const onPickFile = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const file = e.target.files?.[0];
      // Reset the input so picking the same file again re-fires onChange.
      e.target.value = '';
      if (!file) return;
      const kind: 'image' | 'audio' = file.type.startsWith('audio/')
        ? 'audio'
        : 'image';
      void uploadAndAttach(file, file.name, kind);
    },
    [uploadAndAttach],
  );

  const startRecording = useCallback(async () => {
    setError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setError(labels.micDenied);
      return;
    }
    chunksRef.current = [];
    const recorder = new MediaRecorder(stream);
    recorderRef.current = recorder;
    recorder.ondataavailable = (ev) => {
      if (ev.data.size > 0) chunksRef.current.push(ev.data);
    };
    recorder.onstop = () => {
      // Stop all tracks so the mic indicator clears in the browser.
      stream.getTracks().forEach((t) => t.stop());
      // Chrome reports "audio/webm;codecs=opus"; the upload allowlist takes the
      // bare type only.
      const mimeType = (recorder.mimeType || 'audio/webm').split(';')[0]!.trim();
      const blob = new Blob(chunksRef.current, { type: mimeType });
      const ext = mimeType.includes('ogg')
        ? 'ogg'
        : mimeType.includes('mpeg')
          ? 'mp3'
          : mimeType.includes('mp4') || mimeType.includes('aac')
            ? 'm4a'
            : 'webm';
      void uploadAndAttach(blob, `voice-note.${ext}`, 'audio');
    };
    recorder.start();
    setRecording(true);
  }, [labels.micDenied, uploadAndAttach]);

  const stopRecording = useCallback(() => {
    const recorder = recorderRef.current;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    }
    recorderRef.current = null;
    setRecording(false);
  }, []);

  const handleSend = useCallback(async () => {
    const trimmed = text.trim();
    if ((!trimmed && !pending) || sending) return;

    setSending(true);
    setError(null);

    try {
      const res = await fetch('/api/inbox/reply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          conversationId,
          text: trimmed || undefined,
          ...(pending
            ? {
                media: {
                  kind: pending.kind,
                  key: pending.key,
                  mimeType: pending.mimeType,
                },
              }
            : {}),
        }),
      });

      if (!res.ok) {
        // A read-only (viewer) team member gets a distinct, non-alarming notice
        // instead of the generic "send failed" retry copy. OutsideWindow must
        // never look like a retryable free-form failure.
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        if (body.error === 'viewer_read_only') {
          setError(labels.viewerReadOnly);
        } else if (body.error === 'channel_off') {
          setError(labels.channelOff);
        } else if (body.error === 'outside_window') {
          setError(`${labels.outsideWindow} ${labels.needsTemplate}`);
        } else {
          setError(labels.sendFailed);
        }
        return;
      }

      const data = (await res.json().catch(() => ({}))) as {
        aiPaused?: boolean;
        queued?: boolean;
        sent?: boolean;
      };
      // If the server indicates the AI was paused as a result of this manual
      // send (e.g. mode flipped to taken_over), surface the AI-paused notice.
      if (data.aiPaused === true) {
        setShowAiPaused(true);
      }

      // Enqueue is not Kapso delivery. Clear the composer so the pending row
      // can appear; OutsideWindow / failures stamp the row after settle.
      setText('');
      clearPending();
      router.refresh();
    } catch {
      setError(labels.sendFailed);
    } finally {
      setSending(false);
    }
  }, [
    text,
    pending,
    sending,
    conversationId,
    router,
    labels.sendFailed,
    labels.viewerReadOnly,
    labels.channelOff,
    labels.outsideWindow,
    labels.needsTemplate,
    clearPending,
  ]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        void handleSend();
      }
    },
    [handleSend],
  );

  // Disabled states
  if (isOptedOut) {
    return (
      <div className="mt-8 rounded-2xl border border-white/[0.08] bg-surface px-5 py-4">
        <p className="text-sm text-neutral-400">{labels.optedOut}</p>
      </div>
    );
  }

  if (effectiveChannel === 'whatsapp' && !isPaired) {
    return (
      <div className="mt-8 rounded-2xl border border-white/[0.08] bg-surface px-5 py-4">
        <p className="text-sm text-neutral-400">
          {labels.notPaired}{' '}
          <a
            href={`/${locale}/app/whatsapp`}
            className="-my-1 inline-flex min-h-8 items-center text-sand-200 underline underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 rounded"
          >
            {labels.notPairedLink}
          </a>
        </p>
      </div>
    );
  }

  const controlsBusy = sending || uploading;
  const canSend = !sending && !uploading && (text.trim().length > 0 || !!pending);

  return (
    <div className="mt-8">
      {effectiveChannel === 'web' && (
        <p className="mb-2 text-xs font-medium text-sand-200/90">
          {labels.webChatBanner ?? '2-way Web Chat · Replies stream live to the buyer'}
        </p>
      )}
      {effectiveChannel === 'telegram' && (
        <p className="mb-2 text-xs font-medium text-sky-300/90">
          {labels.telegramBanner ?? 'Replying via Telegram Bot'}
        </p>
      )}
      {/* Generic send error */}
      {error && (
        <p
          role="alert"
          className="mb-2 rounded-lg border border-rose-400/25 bg-rose-400/[0.06] px-3 py-2 text-sm text-rose-200"
        >
          {error}
        </p>
      )}
      {/* AI-paused transient notice — auto-dismisses after 6 s */}
      {showAiPaused && (
        <p
          role="status"
          className="mb-2 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-2 text-sm text-neutral-300"
        >
          {labels.aiPausedToast}
        </p>
      )}

      {pending && (
        <div className="mb-2 flex items-center gap-3 rounded-xl border border-white/[0.08] bg-surface px-3 py-2">
          {pending.kind === 'image' ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pending.previewUrl}
              alt={pending.name}
              className="h-12 w-12 rounded-lg object-cover"
            />
          ) : (
            <div className="flex flex-1 items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-300">
                <Microphone size={14} aria-hidden="true" />
                {labels.voiceNote}
              </span>
              {/* eslint-disable-next-line jsx-a11y/media-has-caption */}
              <audio
                controls
                preload="none"
                src={pending.previewUrl}
                className="h-8 max-w-[220px]"
              />
            </div>
          )}
          <button
            type="button"
            onClick={clearPending}
            disabled={sending}
            aria-label={labels.removeAttachment}
            className="ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-lg text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 disabled:opacity-40"
          >
            <X size={16} weight="bold" aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="flex items-end gap-2 rounded-2xl border border-white/[0.08] bg-surface p-3 transition-colors duration-150 ease-out focus-within:border-sand-300/40">
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,audio/*"
          onChange={onPickFile}
          className="hidden"
        />
        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={controlsBusy || recording}
          aria-label={labels.attach}
          title={labels.attach}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-neutral-400 transition-colors duration-150 ease-out hover:bg-surface-hover hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 disabled:cursor-not-allowed disabled:opacity-40"
        >
          <Paperclip size={18} aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => (recording ? stopRecording() : void startRecording())}
          disabled={controlsBusy && !recording}
          aria-label={recording ? labels.stopRecording : labels.record}
          title={recording ? labels.stopRecording : labels.record}
          className={
            'grid h-11 w-11 shrink-0 place-items-center rounded-lg transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 disabled:cursor-not-allowed disabled:opacity-40 ' +
            (recording
              ? 'bg-rose-500/20 text-rose-300 hover:bg-rose-500/30'
              : 'text-neutral-400 hover:bg-surface-hover hover:text-neutral-100')
          }
        >
          {recording ? (
            <Stop size={16} weight="fill" aria-hidden="true" />
          ) : (
            <Microphone size={18} aria-hidden="true" />
          )}
        </button>

        <textarea
          ref={textareaRef}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={handleKeyDown}
          aria-label={labels.placeholder}
          placeholder={recording ? labels.recording : labels.placeholder}
          rows={1}
          disabled={sending || recording}
          className="min-h-10 max-h-32 flex-1 resize-none rounded-lg bg-transparent px-2 py-2 text-sm text-neutral-100 placeholder:text-neutral-500 outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
        />

        {(recording || uploading) && (
          <span className="self-center text-xs font-medium text-neutral-400">
            {recording ? labels.recording : labels.sending}
          </span>
        )}

        <button
          type="button"
          onClick={() => void handleSend()}
          disabled={!canSend}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-lg bg-sand-200 text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:opacity-40"
          aria-label={sending ? labels.sending : labels.send}
        >
          <PaperPlaneTilt size={16} weight="fill" aria-hidden="true" />
        </button>
      </div>
    </div>
  );
}
