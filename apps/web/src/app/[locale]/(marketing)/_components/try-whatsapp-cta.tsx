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
    'inline-flex min-h-11 items-center justify-center rounded-full border border-emerald-400/35 bg-emerald-400/10 px-5 py-3 text-center text-[14.5px] font-semibold text-emerald-100 transition hover:border-emerald-300/60 hover:bg-emerald-400/15 active:scale-[0.98]',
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
