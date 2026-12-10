import { InstagramLogo, TiktokLogo } from '@phosphor-icons/react/dist/ssr';
import { tzLabel } from '@/lib/tz-label';
import { LISTING_EYEBROW } from '@/components/public/listing-chrome';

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
        <div className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-surface-elevated px-3 py-1 text-xs font-medium text-neutral-300">
          <span className="text-neutral-400">{labels.licensePrefix}</span>
          <span className="font-mono tabular-nums text-neutral-100">{licenseNumber}</span>
        </div>
      )}

      {areasServed.length > 0 && (
        <div className={align === 'center' ? 'text-center' : ''}>
          <div className={LISTING_EYEBROW}>
            {labels.areasTitle}
          </div>
          <div className={`mt-2 flex flex-wrap gap-1.5 ${justify}`}>
            {areasServed.map((area) => (
              <span
                key={area}
                className="rounded-md border border-white/[0.08] bg-surface-elevated px-2.5 py-1 text-xs text-neutral-300"
              >
                {area}
              </span>
            ))}
          </div>
        </div>
      )}

      {hoursLine && (
        <div className={align === 'center' ? 'text-center' : ''}>
          <div className={LISTING_EYEBROW}>
            {labels.hoursTitle}
          </div>
          <div className="mt-1 text-sm tabular-nums text-neutral-300">{hoursLine}</div>
        </div>
      )}

      {hasSocial && (
        <div className={`flex items-center gap-2 ${justify}`}>
          {instagram && (
            <SocialLink
              href={`https://instagram.com/${instagram}`}
              label={`${labels.followLabel} Instagram (@${instagram})`}
            >
              <InstagramLogo size={18} aria-hidden="true" />
            </SocialLink>
          )}
          {tiktok && (
            <SocialLink
              href={`https://tiktok.com/@${tiktok}`}
              label={`${labels.followLabel} TikTok (@${tiktok})`}
            >
              <TiktokLogo size={18} aria-hidden="true" />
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
      className="grid h-11 w-11 place-items-center rounded-full border border-white/[0.08] bg-surface-elevated text-neutral-300 transition-colors duration-150 ease-out hover:border-sand-300/40 hover:bg-surface-hover hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
    >
      {children}
    </a>
  );
}
