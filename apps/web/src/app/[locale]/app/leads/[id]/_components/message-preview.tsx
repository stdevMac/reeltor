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
        <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-neutral-500">
          {time}
        </span>
        <span className="line-clamp-1 text-[12.5px] italic text-neutral-400">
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
  // (aiMeta.source in AI_OUT_SOURCES) keeps the Realtor-AI label.
  const author = messageAuthor({ direction, aiMeta });
  const outLabel = author === 'agent' ? youLabel : agentLabel;
  return (
    <div>
      <div
        className={
          'font-mono text-[10px] uppercase tracking-[0.16em] ' +
          (isBuyer ? 'text-neutral-400' : 'text-sand-200')
        }
      >
        <span>{isBuyer ? buyerLabel : outLabel}</span>
        <span className="mx-2 text-neutral-700">·</span>
        <span className="text-neutral-500">{time}</span>
      </div>
      <div
        className={
          'mt-1 rounded-[14px] px-3 py-2 text-[13.5px] leading-snug whitespace-pre-line ' +
          (isBuyer
            ? 'rounded-tl-[4px] bg-white/[0.04] text-neutral-100'
            : 'rounded-tr-[4px] bg-sand-300/[0.08] text-neutral-50 ring-1 ring-sand-300/25')
        }
      >
        {isVoicePlaceholderBody(bodyText) ? (
          <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-neutral-400">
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
