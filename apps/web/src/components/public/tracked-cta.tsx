'use client';

import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from 'react';
import Link from 'next/link';
import { ChatCircle } from '@phosphor-icons/react';
import { trackListingEvent, trackVideoEvent } from '@/lib/public-tracking';

export const OPEN_LISTING_CHAT_EVENT = 'reeltor:open-listing-chat';

interface TrackedWhatsAppLinkProps
  extends Omit<AnchorHTMLAttributes<HTMLAnchorElement>, 'href'> {
  href: string;
  listingId?: string | null;
  demo?: boolean;
  children: ReactNode;
}

/**
 * WhatsApp CTA anchor that fires a `wa_click` conversion beacon when clicked
 * (skipped in demo mode and when optional tracking consent is absent).
 */
export function TrackedWhatsAppLink({
  href,
  listingId,
  demo = false,
  onClick,
  target = '_blank',
  rel = 'noopener',
  children,
  ...rest
}: TrackedWhatsAppLinkProps) {
  return (
    <a
      href={href}
      target={target}
      rel={rel}
      onClick={(e) => {
        if (!demo && listingId) {
          trackListingEvent(listingId, 'wa_click');
        }
        onClick?.(e);
      }}
      {...rest}
    >
      {children}
    </a>
  );
}

interface OpenChatCtaButtonProps
  extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'type'> {
  listingId?: string | null;
  demo?: boolean;
  label: string;
  showIcon?: boolean;
}

/**
 * Primary fallback CTA when WhatsApp is not connected: dispatches
 * `reeltor:open-listing-chat` so the mounted ListingChat panel opens, and
 * fires a `contact_open` conversion beacon.
 */
export function OpenChatCtaButton({
  listingId,
  demo = false,
  label,
  showIcon = true,
  onClick,
  children,
  ...rest
}: OpenChatCtaButtonProps) {
  return (
    <button
      type="button"
      onClick={(e) => {
        if (typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent(OPEN_LISTING_CHAT_EVENT));
        }
        if (!demo && listingId) {
          trackListingEvent(listingId, 'contact_open');
        }
        onClick?.(e);
      }}
      {...rest}
    >
      {showIcon && <ChatCircle size={18} weight="fill" aria-hidden="true" />}
      {children ?? label}
    </button>
  );
}

interface TrackedVideoCtaLinkProps {
  href: string;
  videoSlug: string;
  isWaCta?: boolean;
  className?: string;
  children: ReactNode;
}

/**
 * Video share page CTA link that fires `cta_click` to `/api/public/videos/[slug]/events`.
 */
export function TrackedVideoCtaLink({
  href,
  videoSlug,
  isWaCta = false,
  className,
  children,
}: TrackedVideoCtaLinkProps) {
  const handleClick = () => {
    trackVideoEvent(videoSlug, 'cta_click');
  };

  if (isWaCta) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noopener"
        onClick={handleClick}
        className={className}
      >
        {children}
      </a>
    );
  }

  return (
    <Link href={href} onClick={handleClick} className={className}>
      {children}
    </Link>
  );
}
