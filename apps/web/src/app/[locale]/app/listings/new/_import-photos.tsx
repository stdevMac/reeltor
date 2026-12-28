'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import Image from 'next/image';
import { CircleNotch } from '@phosphor-icons/react';
import { APP_CARD, APP_EYEBROW } from '@/components/app-chrome';
import { useImportPhotosWait } from '../_import-photos-wait';

interface PhotoStatusResponse {
  photoStatus: 'pending' | 'downloading' | 'done' | 'failed' | null;
  total: number;
  downloaded: number;
  photos: Array<{ r2Key: string; url: string }>;
}

interface ImportPhotosLabels {
  downloading: string;
  done: string;
  partial: string;
  failed: string;
  failedHint: string;
}

interface ImportPhotosProps {
  importId: string;
  initialPhotoStatus: string | null;
  labels: ImportPhotosLabels;
}

const POLL_INTERVAL_MS = 2_000;
const POLL_TIMEOUT_MS = 120_000;

export function ImportPhotos({
  importId,
  initialPhotoStatus,
  labels,
}: ImportPhotosProps) {
  const [status, setStatus] = useState<PhotoStatusResponse>({
    photoStatus: (initialPhotoStatus as PhotoStatusResponse['photoStatus']) ?? null,
    total: 0,
    downloaded: 0,
    photos: [],
  });
  const startTime = useRef(Date.now());
  const stopped = useRef(false);
  // The poll timer can elapse while the import is still 'downloading'. Without
  // a terminal flag the status chip spins on "Downloading…" forever. This
  // pivots the UI to the same terminal "couldn't load — add manually" state
  // the server-side 'failed' status shows.
  const [timedOut, setTimedOut] = useState(false);

  const isTerminal =
    status.photoStatus === 'done' ||
    status.photoStatus === 'failed' ||
    status.photoStatus === null ||
    timedOut;

  const { setWaiting } = useImportPhotosWait();
  useEffect(() => {
    setWaiting(!isTerminal);
    return () => setWaiting(false);
  }, [isTerminal, setWaiting]);

  // Slow is fine as long as they keep coming.
  useEffect(() => {
    startTime.current = Date.now();
  }, [status.downloaded]);

  const poll = useCallback(async () => {
    try {
      const res = await fetch(
        `/api/listings/import-from-url/${importId}/photos`,
      );
      if (!res.ok) return;
      const data = (await res.json()) as PhotoStatusResponse;
      setStatus(data);
    } catch {
      // network hiccup — keep polling
    }
  }, [importId]);

  // Hydrate once on mount, ALWAYS — even when the import is already terminal.
  // The server hands the page only `photoStatus`, not the photo list, so a
  // revisited (already 'done') import would otherwise render an empty grid:
  // the polling effect below early-returns on terminal status, so without this
  // first fetch the actual downloaded photos are never loaded.
  useEffect(() => {
    void poll();
  }, [poll]);

  // While the import is still working, keep polling until it goes terminal or
  // the timeout elapses. (The mount fetch above already did the first poll, so
  // this only sets up the repeating timer.)
  useEffect(() => {
    if (isTerminal || stopped.current) return;

    const id = setInterval(() => {
      if (Date.now() - startTime.current > POLL_TIMEOUT_MS) {
        stopped.current = true;
        clearInterval(id);
        setTimedOut(true);
        return;
      }
      void poll();
    }, POLL_INTERVAL_MS);

    return () => clearInterval(id);
  }, [isTerminal, poll]);

  if (status.photoStatus === null && status.total === 0) return null;

  const isPartial =
    status.photoStatus === 'done' && status.downloaded < status.total;

  return (
    <section className={`${APP_CARD} p-5`}>
      <div className="flex items-center justify-between gap-4">
        <StatusLabel
          status={status}
          isPartial={isPartial}
          timedOut={timedOut}
          labels={labels}
        />
        {!timedOut &&
          (status.photoStatus === 'pending' ||
            status.photoStatus === 'downloading') && (
            <CircleNotch
              size={14}
              weight="bold"
              aria-hidden="true"
              className="animate-spin text-sand-200 motion-reduce:animate-none"
            />
          )}
      </div>

      {status.photos.length > 0 && (
        <div className="mt-4 grid grid-cols-4 gap-2 sm:grid-cols-6 md:grid-cols-8">
          {status.photos.map((photo, i) => (
            <div
              key={photo.r2Key}
              className="relative aspect-square animate-in fade-in overflow-hidden rounded-lg border border-white/[0.08] bg-surface-elevated"
              style={{ animationDelay: `${i * 60}ms` }}
            >
              <Image
                src={photo.url}
                alt=""
                fill
                sizes="96px"
                className="object-cover"
                unoptimized
              />
            </div>
          ))}
        </div>
      )}

      {(status.photoStatus === 'failed' || isPartial || timedOut) && (
        <p className="mt-2 text-xs text-neutral-400">
          {labels.failedHint}
        </p>
      )}
    </section>
  );
}

function StatusLabel({
  status,
  isPartial,
  timedOut,
  labels,
}: {
  status: PhotoStatusResponse;
  isPartial: boolean;
  timedOut: boolean;
  labels: ImportPhotosLabels;
}) {
  const cls = `${APP_EYEBROW} tabular-nums`;

  // A timed-out poll is terminal: pivot to the same "couldn't download"
  // label the server-side 'failed' status uses instead of spinning forever.
  if (status.photoStatus === 'failed' || timedOut) {
    return (
      <span className={`${cls} text-rose-300`}>
        {labels.failed}
      </span>
    );
  }

  if (isPartial) {
    return (
      <span className={`${cls} text-sand-200`}>
        {labels.partial
          .replace('__downloaded__', String(status.downloaded))
          .replace('__total__', String(status.total))}
      </span>
    );
  }

  if (status.photoStatus === 'done') {
    return (
      <span className={`${cls} text-sand-200`}>
        {labels.done.replace('__count__', String(status.downloaded))}
      </span>
    );
  }

  // pending or downloading
  return (
    <span className={`${cls} text-neutral-400`}>
      {labels.downloading
        .replace('__downloaded__', String(status.downloaded))
        .replace('__total__', String(status.total))}
    </span>
  );
}
