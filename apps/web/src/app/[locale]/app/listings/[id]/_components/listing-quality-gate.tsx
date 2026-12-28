import Link from 'next/link';
import { ArrowRight } from '@phosphor-icons/react/dist/ssr';

const NO_BEDROOMS = new Set(['land', 'office', 'commercial', 'warehouse']);

/**
 * Soft gate for AI answer quality: thin listings produce weak replies.
 * Surfaces missing price / beds on the overview so agents fix knowledge before
 * buyers hit the WhatsApp assistant.
 */
export function ListingQualityGate({
  priceCents,
  beds,
  propertyType,
  status,
  detailsHref,
  labels,
}: {
  priceCents: number | null;
  beds: number | null;
  propertyType: string | null;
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
  if (beds == null && !NO_BEDROOMS.has(propertyType ?? '')) missing.push(labels.missingBeds);
  if (missing.length === 0) return null;

  return (
    <div
      role="status"
      data-testid="listing-quality-gate"
      className="rounded-2xl border border-amber-400/20 bg-amber-500/[0.04] px-5 py-4"
    >
      <p className="text-sm font-medium text-amber-100">{labels.title}</p>
      <p className="mt-1.5 max-w-[62ch] text-sm leading-relaxed text-neutral-300">
        {labels.body}
      </p>
      <ul className="mt-2 list-inside list-disc text-xs text-neutral-400">
        {missing.map((m) => (
          <li key={m}>{m}</li>
        ))}
      </ul>
      <Link
        href={detailsHref}
        className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-amber-200 transition-colors duration-150 ease-out hover:text-amber-100"
      >
        {labels.cta}
        <ArrowRight size={13} aria-hidden="true" />
      </Link>
    </div>
  );
}
