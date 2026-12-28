'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { X } from '@phosphor-icons/react';
import { APP_EYEBROW } from '@/components/app-chrome';
import { PHOTO_ACCEPT, photoFileContentType } from '@/lib/upload-policy';

const MAX_FILE_MB = 20;
const MAX_FILES = 20;

interface UploadedPhoto {
  r2Key: string;
  intentToken: string;
  previewUrl: string;
}

interface PhotoUploadLabels {
  dropHint: string;
  uploading: string;
  remove: string;
  tooLarge: string;
  unsupportedType: string;
  tooMany: string;
  uploadFailed: string;
}

interface PhotoUploadProps {
  labels: PhotoUploadLabels;
  /** Fires when uploads start and once the last one has settled. */
  onBusyChange?: (busy: boolean) => void;
}

export function PhotoUpload({ labels, onBusyChange }: PhotoUploadProps) {
  const [photos, setPhotos] = useState<UploadedPhoto[]>([]);
  const [uploading, setUploading] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const busy = uploading > 0;

  useEffect(() => {
    onBusyChange?.(busy);
  }, [busy, onBusyChange]);

  const upload = useCallback(
    async (files: File[]) => {
      setError(null);
      const remaining = MAX_FILES - photos.length;
      if (remaining <= 0) {
        setError(labels.tooMany);
        return;
      }
      const batch = files.slice(0, remaining);
      if (files.length > remaining) setError(labels.tooMany);
      setUploading((n) => n + batch.length);

      for (const file of batch) {
        if (file.size > MAX_FILE_MB * 1024 * 1024) {
          setError(labels.tooLarge);
          setUploading((n) => n - 1);
          continue;
        }
        const contentType = photoFileContentType(file);
        if (!contentType) {
          setError(labels.unsupportedType);
          setUploading((n) => n - 1);
          continue;
        }
        try {
          const res = await fetch('/api/upload-url', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              filename: file.name,
              contentType,
              sizeBytes: file.size,
            }),
          });
          if (!res.ok) throw new Error('upload_url_failed');
          const { key, url, intentToken } = (await res.json()) as {
            key: string;
            url: string;
            intentToken: string;
          };

          // Check the storage PUT. A failed upload that we ignored would
          // persist a photo row pointing at an object that never landed.
          const put = await fetch(url, {
            method: 'PUT',
            body: file,
            headers: { 'Content-Type': contentType },
          });
          if (!put.ok) throw new Error('r2_put_failed');

          const previewUrl = URL.createObjectURL(file);
          setPhotos((prev) => [
            ...prev,
            { r2Key: key, intentToken, previewUrl },
          ]);
        } catch {
          setError(labels.uploadFailed);
        } finally {
          setUploading((n) => n - 1);
        }
      }
    },
    [
      photos.length,
      labels.tooLarge,
      labels.tooMany,
      labels.unsupportedType,
      labels.uploadFailed,
    ],
  );

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragOver(false);
      const files = Array.from(e.dataTransfer.files);
      if (files.length > 0) void upload(files);
    },
    [upload],
  );

  const handleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files ?? []);
      if (files.length > 0) void upload(files);
      e.target.value = '';
    },
    [upload],
  );

  const removePhoto = useCallback((index: number) => {
    setPhotos((prev) => {
      const removed = prev[index];
      if (removed) URL.revokeObjectURL(removed.previewUrl);
      return prev.filter((_, i) => i !== index);
    });
  }, []);

  return (
    <div>
      {photos.map((p) => (
        <span key={p.r2Key} className="hidden">
          <input type="hidden" name="photoKeys" value={p.r2Key} />
          <input
            type="hidden"
            name="photoIntentTokens"
            value={p.intentToken}
          />
        </span>
      ))}

      <div
        onDrop={handleDrop}
        onDragOver={(e) => e.preventDefault()}
        onDragEnter={() => setIsDragOver(true)}
        onDragLeave={() => setIsDragOver(false)}
        onClick={() => inputRef.current?.click()}
        className={`cursor-pointer rounded-xl border border-dashed px-6 py-8 text-center transition-colors duration-150 ease-out ${
          isDragOver
            ? 'border-sand-300/40 bg-surface-hover'
            : 'border-white/[0.12] bg-surface-elevated hover:border-white/[0.20] hover:bg-surface-hover'
        }`}
      >
        <p className={`${APP_EYEBROW} text-neutral-400`}>
          {uploading > 0 ? labels.uploading : labels.dropHint}
        </p>
        <input
          ref={inputRef}
          type="file"
          accept={PHOTO_ACCEPT}
          multiple
          aria-label={labels.dropHint}
          onChange={handleChange}
          className="hidden"
        />
      </div>

      {error && (
        <p className="mt-2 text-xs text-rose-300">{error}</p>
      )}

      {photos.length > 0 && (
        <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8">
          {photos.map((photo, i) => (
            <div
              key={photo.r2Key}
              className="group relative aspect-square overflow-hidden rounded-lg border border-white/[0.08] bg-surface-elevated"
            >
              <Image
                src={photo.previewUrl}
                alt=""
                fill
                sizes="96px"
                className="object-cover"
                unoptimized
              />
              <button
                type="button"
                aria-label={labels.remove}
                onClick={(e) => {
                  e.stopPropagation();
                  removePhoto(i);
                }}
                className="absolute right-1 top-1 inline-flex h-6 w-6 items-center justify-center rounded-md bg-black/70 text-neutral-100 transition-colors duration-150 ease-out hover:bg-black/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60"
              >
                <X size={12} weight="bold" aria-hidden="true" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
