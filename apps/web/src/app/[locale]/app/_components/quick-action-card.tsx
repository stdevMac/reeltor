import Link from 'next/link';
import {
  ArrowUpRight,
  ChatsCircle,
  CreditCard,
  FilmSlate,
  MegaphoneSimple,
  ShareNetwork,
  WhatsappLogo,
} from '@phosphor-icons/react/dist/ssr';
import type { Icon } from '@phosphor-icons/react';
import { CopyLink } from '../settings/_components/copy-link';
import type { QuickAction, QuickActionIcon } from './dashboard-quick-actions.model';

const ICONS: Record<QuickActionIcon, Icon> = {
  video: FilmSlate,
  whatsapp: WhatsappLogo,
  inbox: ChatsCircle,
  share: ShareNetwork,
  marketing: MegaphoneSimple,
  // Matches the billing nav icon — reinforces that this card routes to credits.
  credits: CreditCard,
};

export interface CopyCardLabels {
  copy: string;
  copied: string;
  preview: string;
  /** Accessible name for the copy button, scoped so SRs can tell cards apart. */
  copyAria: string;
}

/**
 * One quick-action card. The `link` kind is a single clickable surface; the
 * `copy` kind is a static card carrying two affordances (copy-to-clipboard +
 * open-in-new-tab preview) so it can't be a plain link.
 *
 * Server component — the only interactive piece (clipboard) lives inside the
 * already-client `CopyLink`. Visuals track the dashboard metric/recent cards:
 * the accented variant lifts the highest-value action (video).
 */
export function QuickActionCard({
  action,
  copyLabels,
}: {
  action: QuickAction;
  copyLabels?: CopyCardLabels;
}) {
  const IconCmp = ICONS[action.icon];
  const accent = action.accent ?? false;

  const shell =
    'group relative flex h-full flex-col gap-3 rounded-2xl border p-4 transition-colors duration-150 ease-out md:p-5 ' +
    (accent
      ? 'border-sand-300/35 bg-surface hover:border-sand-300/55 hover:bg-surface-elevated'
      : 'border-white/[0.08] bg-surface hover:border-white/[0.16] hover:bg-surface-elevated');

  const head = (
    <span
      className={
        'inline-flex h-9 w-9 items-center justify-center rounded-lg ' +
        (accent ? 'bg-sand-300/15 text-sand-100' : 'bg-surface-elevated text-neutral-200')
      }
    >
      <IconCmp size={18} weight="regular" aria-hidden="true" />
    </span>
  );

  const body = (
    <span className="block">
      <span
        className={
          'block text-sm font-semibold tracking-tight ' +
          (accent ? 'text-sand-50' : 'text-neutral-50')
        }
      >
        {action.label}
      </span>
      <span className="mt-1 block text-xs leading-relaxed text-neutral-400">
        {action.sublabel}
      </span>
    </span>
  );

  if (action.kind === 'copy') {
    return (
      <div className={shell}>
        {head}
        {body}
        <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
          <CopyLink
            value={action.copyValue}
            copyLabel={copyLabels?.copy ?? 'Copy'}
            copiedLabel={copyLabels?.copied ?? 'Copied'}
            ariaLabel={copyLabels?.copyAria}
          />
          <a
            href={action.previewHref}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1 rounded-lg border border-white/[0.08] bg-surface-elevated px-2.5 py-1.5 text-xs font-medium text-neutral-300 outline-none transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover hover:text-sand-100 focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
          >
            {copyLabels?.preview ?? 'Preview'}
            <ArrowUpRight size={11} weight="bold" aria-hidden="true" />
          </a>
        </div>
      </div>
    );
  }

  return (
    <Link
      href={action.href}
      className={
        shell +
        ' outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas'
      }
    >
      {head}
      {body}
      <ArrowUpRight
        size={15}
        weight="bold"
        aria-hidden="true"
        className={
          'absolute right-4 top-4 transition-transform duration-150 ease-out group-hover:translate-x-0.5 group-hover:-translate-y-0.5 ' +
          (accent ? 'text-sand-200' : 'text-neutral-400')
        }
      />
    </Link>
  );
}
