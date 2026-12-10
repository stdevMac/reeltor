import { tzLabel } from '@/lib/tz-label';

export interface AgentTrustFields {
  licenseNumber: string | null;
  areasServed: string[];
  instagram: string | null;
  tiktok: string | null;
  businessHours: string | null;
  timezone: string | null;
}

export interface AgentTrustLabels {
  /** Prefix before the license number, e.g. "License". */
  licensePrefix: string;
  /** Heading above the area chips, e.g. "Areas served". */
  areasTitle: string;
  /** Heading above the hours line, e.g. "Availability". */
  hoursTitle: string;
  /** Accessible verb for the social links, e.g. "Follow on". */
  followLabel: string;
}

interface Props {
  fields: AgentTrustFields;
  labels: AgentTrustLabels;
  /** Visual alignment — /u centers its header card, /p is left-aligned. */
  align?: 'center' | 'start';
}

/**
 * Whether any trust signal is worth rendering. A lone timezone (no business
 * hours) is intentionally excluded — a GMT offset on its own conveys nothing.
 * Exported so callers can guard surrounding chrome (e.g. a divider) without
 * the component rendering an empty bordered gap.
 */
export function hasAgentTrustSignals(fields: AgentTrustFields): boolean {
  return (
    Boolean(fields.licenseNumber) ||
    fields.areasServed.length > 0 ||
    Boolean(fields.instagram) ||
    Boolean(fields.tiktok) ||
    Boolean(fields.businessHours)
  );
}

/**
 * Shared public render of an agent's trust signals (license, areas served,
 * socials, hours). Used on both /u/[slug] and /p/[slug] so the two pages
 * never drift. Renders nothing when every field is empty.
 */
export function AgentTrustSignals({ fields, labels, align = 'start' }: Props) {
  const { licenseNumber, areasServed, instagram, tiktok, businessHours, timezone } =
    fields;
  const hasSocial = Boolean(instagram || tiktok);
  if (!hasAgentTrustSignals(fields)) return null;

  const tz = tzLabel(timezone);
  const hoursLine = [businessHours, tz].filter(Boolean).join(' · ');
  const alignItems = align === 'center' ? 'items-center text-center' : 'items-start';
  const justify = align === 'center' ? 'justify-center' : 'justify-start';

  return (
    <div className={`flex flex-col gap-4 ${alignItems}`}>
      {licenseNumber && (
        <div className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/[0.03] px-3 py-1 text-[11.5px] font-medium uppercase tracking-[0.08em] text-neutral-300">
          <span className="text-neutral-400">{labels.licensePrefix}</span>
          <span className="text-neutral-200">{licenseNumber}</span>
        </div>
      )}

      {areasServed.length > 0 && (
        <div className={align === 'center' ? 'text-center' : ''}>
          <div className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-neutral-400">
            {labels.areasTitle}
          </div>
          <div className={`mt-2 flex flex-wrap gap-1.5 ${justify}`}>
            {areasServed.map((area) => (
              <span
                key={area}
                className="rounded-full border border-white/10 bg-white/[0.03] px-2.5 py-1 text-[12px] text-neutral-300"
              >
                {area}
              </span>
            ))}
          </div>
        </div>
      )}

      {hoursLine && (
        <div className={align === 'center' ? 'text-center' : ''}>
          <div className="text-[11.5px] font-medium uppercase tracking-[0.1em] text-neutral-400">
            {labels.hoursTitle}
          </div>
          <div className="mt-1 text-[13px] text-neutral-300">{hoursLine}</div>
        </div>
      )}

      {hasSocial && (
        <div className={`flex items-center gap-2 ${justify}`}>
          {instagram && (
            <SocialLink
              href={`https://instagram.com/${instagram}`}
              label={`${labels.followLabel} Instagram (@${instagram})`}
            >
              <InstagramIcon />
            </SocialLink>
          )}
          {tiktok && (
            <SocialLink
              href={`https://tiktok.com/@${tiktok}`}
              label={`${labels.followLabel} TikTok (@${tiktok})`}
            >
              <TikTokIcon />
            </SocialLink>
          )}
        </div>
      )}
    </div>
  );
}

function SocialLink({
  href,
  label,
  children,
}: {
  href: string;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={label}
      className="grid h-9 w-9 place-items-center rounded-full border border-white/10 bg-white/[0.03] text-neutral-300 outline-none transition hover:border-sand-300/50 hover:text-sand-100 focus-visible:ring-2 focus-visible:ring-sand-300/50"
    >
      {children}
    </a>
  );
}

function InstagramIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="5" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="12" cy="12" r="4" stroke="currentColor" strokeWidth="1.6" />
      <circle cx="17.5" cy="6.5" r="1.1" fill="currentColor" />
    </svg>
  );
}

function TikTokIcon() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M16.5 3c.3 2.1 1.6 3.7 3.5 4v2.4c-1.3 0-2.5-.4-3.5-1v5.6a5.5 5.5 0 1 1-5.5-5.5c.3 0 .6 0 .9.1v2.5a3 3 0 1 0 2.1 2.9V3h2Z" />
    </svg>
  );
}
