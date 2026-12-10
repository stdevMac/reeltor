'use client';

import { useState } from 'react';
import { APP_EYEBROW } from '@/components/app-chrome';

// Mirrors LogoUploader, but the avatar is stored on agent_profile (not
// users) so the resulting R2 key is submitted via the surrounding profile
// form rather than via /api/me. A hidden input keeps the latest key
// synced into formData so a single submit picks up name + slug + avatar
// atomically.
export function AvatarUploader({
  initialUrl,
  initialKey,
  labels,
  controlId,
}: {
  initialUrl: string | null;
  initialKey: string | null;
  controlId?: string;
  labels: {
    label: string;
    hint: string;
    pick: string;
    uploading: string;
    remove: string;
    alt: string;
    uploadError: string;
  };
}) {
  const [currentUrl, setCurrentUrl] = useState<string | null>(initialUrl);
  const [currentKey, setCurrentKey] = useState<string | null>(initialKey);
  const [uploading, setUploading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  async function handlePick(file: File) {
    setErr(null);
    setUploading(true);
    try {
      const presign = await fetch('/api/upload-url', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          filename: file.name,
          contentType: file.type || 'image/jpeg',
          sizeBytes: file.size,
        }),
      });
      if (!presign.ok) {
        setErr(labels.uploadError);
        return;
      }
      const { key, url } = (await presign.json()) as {
        key: string;
        url: string;
      };
      const put = await fetch(url, {
        method: 'PUT',
        headers: { 'content-type': file.type || 'image/jpeg' },
        body: file,
      });
      if (!put.ok) {
        setErr(labels.uploadError);
        return;
      }
      // Surface the just-picked file immediately. The presigned download
      // URL takes over on the next page render.
      setCurrentUrl(URL.createObjectURL(file));
      setCurrentKey(key);
    } catch {
      // Network failure (fetch rejected, JSON parse threw). Without this the
      // spinner clears via finally but the user gets no explanation.
      setErr(labels.uploadError);
    } finally {
      setUploading(false);
    }
  }

  function handleRemove() {
    setCurrentUrl(null);
    setCurrentKey('');
  }

  return (
    <div>
      <input
        type="hidden"
        name="avatarR2Key"
        value={currentKey ?? ''}
        readOnly
      />
      <div className={`block ${APP_EYEBROW} text-neutral-400`}>
        {labels.label}
      </div>
      <div className="mt-3 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
        <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-full border border-white/[0.08] bg-canvas">
          {currentUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={currentUrl}
              alt={labels.alt}
              className="h-full w-full object-cover"
            />
          ) : (
            <span className="font-mono text-[10px] uppercase tracking-[0.18em] text-neutral-400">
              —
            </span>
          )}
        </div>
        <div className="flex flex-col gap-2">
          <label className="cursor-pointer rounded-full border border-sand-300/40 bg-sand-300/[0.06] px-3 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-sand-100 transition hover:bg-sand-300/[0.12] focus-within:ring-2 focus-within:ring-sand-300/60 focus-within:ring-offset-2 focus-within:ring-offset-canvas">
            {uploading ? labels.uploading : labels.pick}
            <input
              id={controlId}
              type="file"
              accept="image/*"
              className="sr-only"
              disabled={uploading}
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void handlePick(f);
              }}
            />
          </label>
          {currentUrl && (
            <button
              type="button"
              onClick={handleRemove}
              disabled={uploading}
              className="font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-rose-200"
            >
              {labels.remove}
            </button>
          )}
        </div>
      </div>
      <p className="mt-2 max-w-[44ch] text-[12px] leading-relaxed text-neutral-400">
        {labels.hint}
      </p>
      {err && (
        <p className="mt-2 font-mono text-[11px] text-rose-300">{err}</p>
      )}
    </div>
  );
}
