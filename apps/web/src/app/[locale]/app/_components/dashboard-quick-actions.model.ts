/**
 * Pure model for the dashboard "Quick actions" strip.
 */

import { marketingPageHref } from '@/lib/marketing/share';

export type QuickActionIcon = 'video' | 'whatsapp' | 'inbox' | 'share' | 'credits' | 'marketing';

interface QuickActionBase {
  key: 'video' | 'whatsapp' | 'share' | 'marketing';
  icon: QuickActionIcon;
  label: string;
  sublabel: string;
  /** Visually lift the highest-value action (video = the core product value). */
  accent?: boolean;
}

export interface QuickActionLink extends QuickActionBase {
  kind: 'link';
  href: string;
}

export interface QuickActionCopy extends QuickActionBase {
  kind: 'copy';
  /** Absolute URL dropped into the clipboard. */
  copyValue: string;
  /** Same URL, opened in a new tab via the card's "preview" affordance. */
  previewHref: string;
}

export type QuickAction = QuickActionLink | QuickActionCopy;

interface ActionLabel {
  label: string;
  sublabel: string;
}

export interface BuildQuickActionsInput {
  locale: string;
  whatsappPaired: boolean;
  /** Whether WhatsApp transport is enabled on this instance (default true). */
  whatsappEnabled?: boolean;
  /** Most recent listing id, or null when the agent has none yet. */
  recentListingId: string | null;
  /** Absolute public-profile URL, or null when no slug is known. */
  publicProfileUrl: string | null;
  /** Whether the most recent listing has at least one photo. */
  recentListingHasPhotos: boolean;
  labels: {
    video: ActionLabel;
    connectWhatsapp: ActionLabel;
    openInbox: ActionLabel;
    share: ActionLabel;
    marketing: ActionLabel;
  };
}

export function buildQuickActions(input: BuildQuickActionsInput): QuickAction[] {
  const {
    locale,
    whatsappPaired,
    whatsappEnabled = true,
    recentListingId,
    publicProfileUrl,
    recentListingHasPhotos,
    labels,
  } = input;
  const app = `/${locale}/app`;
  const actions: QuickAction[] = [];

  actions.push({
    key: 'video',
    kind: 'link',
    icon: 'video',
    accent: true,
    label: labels.video.label,
    sublabel: labels.video.sublabel,
    href: recentListingId
      ? `${app}/listings/${recentListingId}?tab=${
          recentListingHasPhotos ? 'video' : 'photos'
        }`
      : `${app}/listings`,
  });

  if (recentListingId && recentListingHasPhotos) {
    actions.push({
      key: 'marketing',
      kind: 'link',
      icon: 'marketing',
      label: labels.marketing.label,
      sublabel: labels.marketing.sublabel,
      href: marketingPageHref(locale, {
        listingId: recentListingId,
        template: 'just_listed',
      }),
    });
  }

  actions.push(
    whatsappPaired || !whatsappEnabled
      ? {
          key: 'whatsapp',
          kind: 'link',
          icon: 'inbox',
          label: labels.openInbox.label,
          sublabel: labels.openInbox.sublabel,
          href: `${app}/inbox`,
        }
      : {
          key: 'whatsapp',
          kind: 'link',
          icon: 'whatsapp',
          label: labels.connectWhatsapp.label,
          sublabel: labels.connectWhatsapp.sublabel,
          href: `${app}/whatsapp`,
        },
  );

  if (publicProfileUrl) {
    actions.push({
      key: 'share',
      kind: 'copy',
      icon: 'share',
      label: labels.share.label,
      sublabel: labels.share.sublabel,
      copyValue: publicProfileUrl,
      previewHref: publicProfileUrl,
    });
  }

  return actions;
}
