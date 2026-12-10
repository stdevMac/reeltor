import Link from 'next/link';

/**
 * Soft gate for AI answer quality: thin listings produce weak replies.
 * Surfaces missing price / beds on the overview so agents fix knowledge before
 * buyers hit the WhatsApp assistant.
 */
export function ListingQualityGate({
  priceCents,
  beds,
  status,
  detailsHref,
  labels,
}: {
  priceCents: number | null;
  beds: number | null;
  status: string;
  detailsHref: string;
  labels: {
    title: string;
    body: string;
    missingPrice: string;
    missingBeds: string;
    cta: string;
  };
}) {
  if (status !== 'active') return null;
  const missing: string[] = [];
  if (priceCents == null || priceCents <= 0) missing.push(labels.missingPrice);
  if (beds == null) missing.push(labels.missingBeds);
  if (missing.length === 0) return null;

  return (
    <div
      role="status"
      data-testid="listing-quality-gate"
      className="rounded-2xl border border-amber-400/20 bg-amber-500/[0.04] px-5 py-4"
    >
      <p className="font-medium text-[14px] text-amber-100">{labels.title}</p>
      <p className="mt-1.5 max-w-[62ch] text-[13.5px] leading-relaxed text-neutral-300">
        {labels.body}
      </p>
      <ul className="mt-2 list-inside list-disc text-[13px] text-neutral-400">
        {missing.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
      <Link
        href={detailsHref}
        className="mt-3 inline-flex font-mono text-[11px] uppercase tracking-[0.16em] text-amber-200 hover:text-amber-100"
      >
        {labels.cta} →
      </Link>
    </div>
  );
}
