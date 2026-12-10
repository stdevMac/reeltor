import Link from 'next/link';

/**
 * Surfaced on the listing overview when status !== 'active'. The WhatsApp AI
 * only answers from active inventory (wa-runner listing-anchor). Without this
 * banner agents finish setup, stay on draft, and wonder why buyers only get
 * escalations.
 */
export function ListingAiReadiness({
  status,
  detailsHref,
  labels,
}: {
  status: string;
  detailsHref: string;
  labels: {
    draftTitle: string;
    draftBody: string;
    draftCta: string;
    otherTitle: string;
    otherBody: string;
    otherCta: string;
  };
}) {
  if (status === 'active') return null;

  const isDraft = status === 'draft';
  const title = isDraft ? labels.draftTitle : labels.otherTitle;
  const body = isDraft ? labels.draftBody : labels.otherBody;
  const cta = isDraft ? labels.draftCta : labels.otherCta;

  return (
    <div
      role="status"
      data-testid="listing-ai-readiness"
      data-status={status}
      className="rounded-2xl border border-amber-400/25 bg-amber-500/[0.05] px-5 py-4"
    >
      <p className="font-medium text-[14px] text-amber-100">{title}</p>
      <p className="mt-1.5 max-w-[62ch] text-[13.5px] leading-relaxed text-neutral-300">
        {body}
      </p>
      <Link
        href={detailsHref}
        className="mt-3 inline-flex font-mono text-[11px] uppercase tracking-[0.16em] text-amber-200 hover:text-amber-100"
      >
        {cta} →
      </Link>
    </div>
  );
}
