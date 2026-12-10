'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { APP_BTN_SECONDARY, APP_EYEBROW } from '@/components/app-chrome';

export function LogoUploader({
  initialUrl,
  labels,
}: {
  initialUrl: string | null;
  labels: {
    label: string;
    hint: string;
    pick: string;
    uploading: string;
    remove: string;
    alt: string;
    uploadError: string;
    saveError: string;
  };
}) {
  const router = useRouter();
  const [currentUrl, setCurrentUrl] = useState<string | null>(initialUrl);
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
          contentType: file.type || 'image/png',
          sizeBytes: file.size,
        }),
      });
      if (!presign.ok) {
        setErr(labels.uploadError);
        return;
      }
      const { key, url } = (await presign.json()) as { key: string; url: string };
      const put = await fetch(url, {
        method: 'PUT',
        headers: { 'content-type': file.type || 'image/png' },
        body: file,
      });
      if (!put.ok) {
        setErr(labels.uploadError);
        return;
      }
      const patch = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ brandLogoR2Key: key }),
      });
      if (!patch.ok) {
        setErr(labels.saveError);
        return;
      }
      // Optimistically show the local file URL until the server-rendered
      // presigned URL replaces it on the next refresh.
      setCurrentUrl(URL.createObjectURL(file));
      router.refresh();
    } catch {
      // Network failure (fetch rejected, JSON parse threw). Surface it
      // rather than silently clearing the spinner with no explanation.
      setErr(labels.uploadError);
    } finally {
      setUploading(false);
    }
  }

  async function handleRemove() {
    setErr(null);
    setUploading(true);
    try {
      const patch = await fetch('/api/me', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ brandLogoR2Key: null }),
      });
      if (!patch.ok) {
        setErr(labels.saveError);
        return;
      }
      setCurrentUrl(null);
      router.refresh();
    } catch {
      setErr(labels.saveError);
    } finally {
      setUploading(false);
    }
  }

  return (
    <div>
      <div className={`block ${APP_EYEBROW} text-neutral-400`}>
        {labels.label}
      </div>
      <div className="mt-3 flex flex-col items-start gap-4 sm:flex-row sm:items-center">
        <div className="flex h-20 w-20 items-center justify-center overflow-hidden rounded-2xl border border-white/[0.08] bg-canvas">
          {currentUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={currentUrl}
              alt={labels.alt}
              className="h-full w-full object-contain"
            />
          ) : (
            <span className="text-xs font-medium text-neutral-400">
              —
            </span>
          )}
        </div>
        <div className="flex flex-col items-start gap-2">
          <label
            className={`${APP_BTN_SECONDARY} min-h-9 cursor-pointer px-3 py-1.5 text-xs focus-within:ring-2 focus-within:ring-sand-300/40 focus-within:ring-offset-2 focus-within:ring-offset-canvas`}
          >
            {uploading ? labels.uploading : labels.pick}
            <input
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
              onClick={() => void handleRemove()}
              disabled={uploading}
              className="rounded-md px-1 py-0.5 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-rose-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
            >
              {labels.remove}
            </button>
          )}
        </div>
      </div>
      <p className="mt-2 max-w-[44ch] text-xs leading-relaxed text-neutral-400">
        {labels.hint}
      </p>
      {err && (
        <p className="mt-2 text-xs text-rose-300">{err}</p>
      )}
    </div>
  );
}
