'use client';

/**
 * /listings/new specific chrome around the shared PortalLinkPaste: the
 * what-happens-next strip and the post-import success hint. The paste
 * mechanics themselves live in components/listings/portal-link-paste.tsx so
 * every surface behaves identically.
 */
import { PortalLinkPaste } from '@/components/listings/portal-link-paste';

interface ImportFieldLabels {
  title: string;
  description: string;
  placeholder: string;
  submit: string;
  submitting: string;
  successHint: string;
  nextStepsTitle: string;
  nextSteps: string[];
  errors: {
    unsupportedSource: string;
    network: string;
    failed: string;
    empty: string;
    limitExceeded: string;
    upgradeCta: string;
    viewerReadOnly: string;
  };
}

export function ImportFromUrlField({
  locale,
  initialError,
  importStatus,
  labels,
}: {
  locale: string;
  initialError?: string | null;
  importStatus?: 'succeeded' | 'failed' | 'pending' | null;
  labels: ImportFieldLabels;
}) {
  return (
    <PortalLinkPaste
      locale={locale}
      initialError={initialError}
      destinationHref={`/${locale}/app/listings/new?importId={id}`}
      labels={{
        title: labels.title,
        description: labels.description,
        placeholder: labels.placeholder,
        submit: labels.submit,
        submitting: labels.submitting,
        errors: labels.errors,
      }}
    >
      {labels.nextSteps.length > 0 && (
        <div className="mt-4 rounded-md border border-sand-300/15 bg-sand-300/[0.04] px-4 py-3">
          <h3 className="text-[13px] font-medium text-sand-100">
            {labels.nextStepsTitle}
          </h3>
          <ul className="mt-2 grid gap-1.5 text-[12.5px] leading-relaxed text-neutral-300 sm:grid-cols-3">
            {labels.nextSteps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ul>
        </div>
      )}
      {importStatus === 'succeeded' && (
        <p className="mt-3 text-[12.5px] text-neutral-400">{labels.successHint}</p>
      )}
    </PortalLinkPaste>
  );
}
