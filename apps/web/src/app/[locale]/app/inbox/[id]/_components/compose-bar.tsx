'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

function SendIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="m22 2-7 20-4-9-9-4Z" />
      <path d="M22 2 11 13" />
    </svg>
  );
}

function PaperclipIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="m21.44 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}

function MicIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
      <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
      <line x1="12" x2="12" y1="19" y2="22" />
    </svg>
  );
}

function StopIcon({ className }: { className?: string }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={className}
      aria-hidden="true"
    >
      <rect x="6" y="6" width="12" height="12" rx="2" />
    </svg>
  );
}

export interface ComposeBarLabels {
  placeholder: string;
  send: string;
  sending: string;
  notPaired: string;
  notPairedLink: string;
  optedOut: string;
  aiPausedToast: string;
  sendFailed: string;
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
      const mimeType = recorder.mimeType || 'audio/webm';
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
      <div className="mt-8 rounded-[18px] border border-white/[0.06] bg-surface px-5 py-4">
        <p className="text-[13px] text-neutral-400">{labels.optedOut}</p>
      </div>
    );
  }

  if (effectiveChannel === 'whatsapp' && !isPaired) {
    return (
      <div className="mt-8 rounded-[18px] border border-white/[0.06] bg-surface px-5 py-4">
        <p className="text-[13px] text-neutral-400">
          {labels.notPaired}{' '}
          <a
            href={`/${locale}/app/whatsapp`}
            className="-my-1 inline-flex min-h-8 items-center text-sand-200 underline underline-offset-2 transition hover:text-sand-100"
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
        <p className="mb-2 font-mono text-[11px] uppercase tracking-[0.14em] text-sand-200/80">
          {labels.webChatBanner ?? '2-way Web Chat · Replies stream live to the buyer'}
        </p>
      )}
      {effectiveChannel === 'telegram' && (
        <p className="mb-2 font-mono text-[11px] uppercase tracking-[0.14em] text-sky-300/85">
          {labels.telegramBanner ?? 'Replying via Telegram Bot'}
        </p>
      )}
      {/* Generic send error */}
      {error && (
        <p
          role="alert"
          className="mb-2 rounded-md border border-red-500/20 bg-red-500/[0.06] px-3 py-2 text-[13px] text-red-300"
        >
          {error}
        </p>
      )}
      {/* AI-paused transient notice — auto-dismisses after 6 s */}
      {showAiPaused && (
        <p
          role="status"
          className="mb-2 rounded-md border border-white/10 bg-white/[0.03] px-3 py-2 text-[13px] text-neutral-300"
        >
          {labels.aiPausedToast}
        </p>
      )}

      {pending && (
        <div className="mb-2 flex items-center gap-3 rounded-[14px] border border-white/[0.06] bg-surface px-3 py-2">
          {pending.kind === 'image' ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={pending.previewUrl}
              alt={pending.name}
              className="h-12 w-12 rounded-[8px] object-cover"
            />
          ) : (
            <div className="flex flex-1 items-center gap-2">
              <span className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400">
                🎤 {labels.voiceNote}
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
            className="ml-auto grid h-9 w-9 shrink-0 place-items-center rounded-full text-neutral-400 transition hover:bg-white/[0.06] hover:text-neutral-100 disabled:opacity-40"
          >
            <span aria-hidden="true" className="text-[16px] leading-none">
              ×
            </span>
          </button>
        </div>
      )}

      <div className="flex items-end gap-2 rounded-[18px] border border-white/[0.06] bg-surface p-3 glass-edge">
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
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-neutral-400 transition hover:bg-white/[0.06] hover:text-neutral-100 disabled:opacity-40 disabled:cursor-not-allowed"
        >
          <PaperclipIcon className="h-[18px] w-[18px]" />
        </button>
        <button
          type="button"
          onClick={() => (recording ? stopRecording() : void startRecording())}
          disabled={controlsBusy && !recording}
          aria-label={recording ? labels.stopRecording : labels.record}
          title={recording ? labels.stopRecording : labels.record}
          className={
            'grid h-11 w-11 shrink-0 place-items-center rounded-full transition disabled:opacity-40 disabled:cursor-not-allowed ' +
            (recording
              ? 'bg-red-500/20 text-red-300 hover:bg-red-500/30'
              : 'text-neutral-400 hover:bg-white/[0.06] hover:text-neutral-100')
          }
        >
          {recording ? (
            <StopIcon className="h-[16px] w-[16px]" />
          ) : (
            <MicIcon className="h-[18px] w-[18px]" />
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
          className="min-h-[40px] max-h-[120px] flex-1 resize-none bg-transparent px-2 py-1.5 text-[14px] text-neutral-100 placeholder:text-neutral-500 outline-none"
        />

        {(recording || uploading) && (
          <span className="self-center font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-400">
            {recording ? labels.recording : labels.sending}
          </span>
        )}

        <button
          type="button"
          onClick={() => void handleSend()}
          disabled={!canSend}
          className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-sand-200 text-neutral-950 transition hover:bg-sand-100 active:scale-[0.95] disabled:opacity-40 disabled:cursor-not-allowed"
          aria-label={sending ? labels.sending : labels.send}
        >
          <SendIcon className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
