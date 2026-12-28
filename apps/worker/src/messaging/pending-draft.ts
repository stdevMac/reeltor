import type { Locale } from '@reeltor/i18n';
import type { SentMeta } from './policy';

/** What waits in `conversations.pending_draft` for the agent's OK. */
export interface PendingDraft {
  kind: 'text' | 'photos' | 'video';
  /** The reply, or the caption that rides on the media. */
  text: string;
  /** Provider id of the message that asked the agent, to match a quoted "OK". */
  proposalId?: string | null;
  /** How many photos the agent was asked about. */
  photoCount?: number;
  /** Language of the AI-photo marker, added to the caption when sending. */
  markerLocale?: Locale;
  /** Goes on the message once it is sent: before that a number picks nothing. */
  sentMeta?: SentMeta;
  /**
   * The listing it is about; null for a question about which one. Once the
   * thread is about another, the draft is dropped. Not known for older drafts.
   */
  listingId?: string | null;
}

// U+0001 is valid in a PostgreSQL text column and no model writes it, so none
// of these prefixes can be mistaken for a reply.
const DRAFT_PREFIX = '\x01reeltor:draft\x01';
/** Drafts parked by earlier releases: a bare text, or a prefix and a caption. */
const OLD_VIDEO_PREFIX = '\x01reeltor:video\x01';
const OLD_PHOTOS_PREFIX = '\x01reeltor:photos\x01';

export function encodePendingDraft(draft: PendingDraft): string {
  return `${DRAFT_PREFIX}${JSON.stringify(draft)}`;
}

export function decodePendingDraft(stored: string): PendingDraft {
  if (stored.startsWith(DRAFT_PREFIX)) {
    return JSON.parse(stored.slice(DRAFT_PREFIX.length)) as PendingDraft;
  }
  if (stored.startsWith(OLD_VIDEO_PREFIX)) {
    return { kind: 'video', text: stored.slice(OLD_VIDEO_PREFIX.length) };
  }
  if (stored.startsWith(OLD_PHOTOS_PREFIX)) {
    return { kind: 'photos', text: stored.slice(OLD_PHOTOS_PREFIX.length) };
  }
  return { kind: 'text', text: stored };
}
