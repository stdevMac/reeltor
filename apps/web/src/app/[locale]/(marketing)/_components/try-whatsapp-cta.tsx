import { buildWaHref } from '@/app/[locale]/app/_components/share-text';

export function TryWhatsAppCta({
  phoneDigits,
  label,
  prefill,
  className = '',
}: {
  phoneDigits: string;
  label: string;
  prefill: string;
  className?: string;
}) {
  const digits = (phoneDigits ?? '').replace(/\D/g, '');
  if (!digits) return null;

  const href = buildWaHref({ phoneDigits: digits, text: prefill });
  const classes = [
    'inline-flex min-h-11 items-center justify-center rounded-lg border border-emerald-400/35 bg-emerald-400/10 px-5 py-3 text-center text-sm font-semibold text-emerald-100 transition-colors duration-150 ease-out hover:border-emerald-300/60 hover:bg-emerald-400/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className={classes}>
      {label}
    </a>
  );
}
