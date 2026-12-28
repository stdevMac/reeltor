import { Microphone } from '@phosphor-icons/react/dist/ssr';
import { extractEscalationAsk, isVoicePlaceholderBody } from '@/lib/inbox-format';
import { messageAuthor } from '@/lib/message-author';
import { formatLocalClock } from '@/lib/day-range';

interface Props {
  direction: string;
  bodyText: string;
  createdAt: string;
  locale: string;
  /** Agent IANA zone so preview timestamps match the inbox transcript. */
  timeZone?: string;
  buyerLabel: string;
  /** Label for an AI-authored outbound message ("Realtor AI"). */
  agentLabel: string;
  /** Label for a human-agent outbound message ("You" / "Vos" / "Você"). */
  youLabel: string;
  voiceLabel: string;
  waMessageId?: string | null;
  aiMeta?: Record<string, unknown> | null;
}

const PREVIEW_CLOCK: Intl.DateTimeFormatOptions = {
  hour: '2-digit',
  minute: '2-digit',
  month: 'short',
  day: 'numeric',
};

function fmtTime(locale: string, timeZone: string, d: Date): string {
  return formatLocalClock(locale, timeZone, d, PREVIEW_CLOCK);
}

// Compact single message bubble for the lead detail conversation
// preview. Mirrors the inbox's bubble styling but trimmed for a
// sidebar-width column. System / escalation rows are flattened into a
// faded italic line.
export function MessagePreview({
  direction,
  bodyText,
  createdAt,
  locale,
  timeZone = 'UTC',
  buyerLabel,
  agentLabel,
  youLabel,
  voiceLabel,
  waMessageId,
  aiMeta = null,
}: Props) {
  const time = fmtTime(locale, timeZone, new Date(createdAt));

  if (
    direction === 'system' ||
    direction === 'escalation_out' ||
    direction === 'agent_reply_in'
  ) {
    return (
      <div className="flex items-baseline gap-2 pl-1">
        <span className="font-mono text-xs tabular-nums text-neutral-400">
          {time}
        </span>
        <span className="line-clamp-1 text-xs italic text-neutral-400">
          {direction === 'escalation_out'
            ? extractEscalationAsk(bodyText)
            : bodyText}
        </span>
      </div>
    );
  }

  const isBuyer = direction === 'in';
  // Attribute outbound bubbles by true author so a hand-typed agent reply
  // (direction='out', aiMeta=null) reads as "You"/"Vos"/"Você" — not
  // "Realtor AI" — matching the inbox transcript. Only AI-authored outbound
  // keeps the Realtor-AI label.
  const author = messageAuthor({ direction, waMessageId, aiMeta });
  const outLabel = author === 'agent' ? youLabel : agentLabel;
  return (
    <div>
      <div
        className={
          'text-xs font-medium ' +
          (isBuyer ? 'text-neutral-400' : 'text-sand-200')
        }
      >
        <span>{isBuyer ? buyerLabel : outLabel}</span>
        <span className="mx-2 text-neutral-500">·</span>
        <span className="font-mono tabular-nums text-neutral-400">{time}</span>
      </div>
      <div
        className={
          'mt-1 rounded-xl px-3 py-2 text-sm leading-snug whitespace-pre-line ' +
          (isBuyer
            ? 'rounded-tl border border-white/[0.08] bg-surface-elevated text-neutral-100'
            : 'rounded-tr border border-sand-300/25 bg-sand-300/[0.08] text-neutral-50')
        }
      >
        {isVoicePlaceholderBody(bodyText) ? (
          <span className="inline-flex items-center gap-1.5 text-xs font-medium text-neutral-400">
            <Microphone size={13} aria-hidden="true" />
            {voiceLabel}
          </span>
        ) : (
          bodyText
        )}
      </div>
    </div>
  );
}
