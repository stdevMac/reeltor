'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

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
      {err && <span className="text-[11px] text-rose-300">{err}</span>}
      <button
        disabled={pending}
        onClick={onClick}
        className="rounded-md border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-[12px] text-neutral-300 hover:bg-white/[0.08] disabled:opacity-50"
      >
        {pending ? '…' : 'Retry'}
      </button>
    </span>
  );
}
