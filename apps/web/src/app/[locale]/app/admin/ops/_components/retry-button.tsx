'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { APP_BTN_SECONDARY } from '@/components/app-chrome';

export function RetryButton({ videoId }: { videoId: string }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const onClick = async () => {
    setPending(true);
    setErr(null);
    try {
      const res = await fetch(`/api/admin/videos/${videoId}/retry`, { method: 'POST' });
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setErr(body.error ?? `HTTP ${res.status}`);
      } else {
        router.refresh();
      }
    } catch {
      setErr('Network error');
    } finally {
      setPending(false);
    }
  };

  return (
    <span className="inline-flex items-center gap-2">
      {err && <span className="text-xs text-rose-300">{err}</span>}
      <button
        type="button"
        disabled={pending}
        onClick={onClick}
        className={`${APP_BTN_SECONDARY} min-h-10 px-3 py-1.5 text-xs sm:min-h-8 sm:px-2.5 sm:py-1`}
      >
        {pending ? '…' : 'Retry'}
      </button>
    </span>
  );
}
