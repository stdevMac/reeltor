'use client';

/**
 * Flyer / screenshot import. Posts one image, then navigates to
 * ?importId=<id> so the server component pre-fills the form. The agent
 * confirms every field; nothing is published from here.
 */
import { useRef, useState, type ChangeEvent } from 'react';
import { useRouter } from 'next/navigation';

export interface FlyerImportLabels {
  title: string;
  description: string;
  submit: string;
  submitting: string;
  errors: {
    unsupportedMediaType: string;
    tooLarge: string;
    budgetExhausted: string;
    failed: string;
    viewerReadOnly: string;
  };
}

const ERRORS: Record<string, keyof FlyerImportLabels['errors']> = {
  unsupported_media_type: 'unsupportedMediaType',
  image_too_large: 'tooLarge',
  vision_budget_exhausted: 'budgetExhausted',
  viewer_read_only: 'viewerReadOnly',
};

export function ImportFromFlyer({
  locale,
  labels,
}: {
  locale: string;
  labels: FlyerImportLabels;
}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onPick(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || pending) return;
    setError(null);
    setPending(true);
    const body = new FormData();
    body.set('file', file);
    let res: Response;
    try {
      res = await fetch('/api/listings/import-from-image', { method: 'POST', body });
    } catch {
      setPending(false);
      setError(labels.errors.failed);
      return;
    }
    let data: { id?: string; error?: string } = {};
    try {
      data = (await res.json()) as { id?: string; error?: string };
    } catch {
      // fall through to the generic error below
    }
    if (!res.ok || !data.id) {
      setPending(false);
      setError(labels.errors[ERRORS[data.error ?? ''] ?? 'failed']);
      return;
    }
    router.replace(`/${locale}/app/listings/new?importId=${data.id}`);
    router.refresh();
  }

  return (
    <section className="rounded-xl border border-white/10 bg-white/[0.02] p-4">
      <h2 className="text-sm font-medium text-sand-100">{labels.title}</h2>
      <p className="mt-1 text-[13px] text-sand-300">{labels.description}</p>
      <input
        ref={inputRef}
        type="file"
        accept="image/jpeg,image/png,image/webp"
        capture="environment"
        className="sr-only"
        aria-label={labels.submit}
        tabIndex={-1}
        onChange={onPick}
      />
      <button
        type="button"
        disabled={pending}
        onClick={() => inputRef.current?.click()}
        className="mt-3 rounded-lg border border-white/15 px-3 py-2 text-[13px] text-sand-100 disabled:opacity-60"
      >
        {pending ? labels.submitting : labels.submit}
      </button>
      {error && (
        <p role="alert" className="mt-2 text-[13px] text-amber-200">
          {error}
        </p>
      )}
    </section>
  );
}
