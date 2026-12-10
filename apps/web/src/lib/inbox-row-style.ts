/**
 * Per-row visual treatment for the inbox list (INBOX-01).
 *
 * Deliberately restrained: a small sand marker plus one step of extra contrast
 * on the name and preview. No background fill, no border, no glow · the list is
 * scanned top to bottom and a filled row would fight the mode pill that already
 * carries colour. Read rows keep their EXACT current classes, so an agent with
 * no unread threads sees a byte-identical list.
 */
export interface InboxRowStyle {
  /** Classes for the buyer-name span. */
  name: string;
  /** Classes for the last-message preview span. */
  preview: string;
  /** Whether to render the unread dot in the avatar cell. */
  showMarker: boolean;
}

export function inboxRowStyle(unread: boolean): InboxRowStyle {
  return {
    name: unread
      ? 'min-w-0 truncate text-[15.5px] font-medium text-neutral-50'
      : 'min-w-0 truncate text-[15.5px] text-neutral-100',
    preview: unread
      ? 'line-clamp-2 text-[13px] leading-snug text-neutral-200 sm:line-clamp-1'
      : 'line-clamp-2 text-[13px] leading-snug text-neutral-400 sm:line-clamp-1',
    showMarker: unread,
  };
}
