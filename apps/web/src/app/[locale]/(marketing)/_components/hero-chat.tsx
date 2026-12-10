import { Check } from '@phosphor-icons/react/dist/ssr';

interface HeroChatProps {
  agentName: string;
  context: string;
  buyer: string;
  command: string;
  agentReply: string;
  ts: string;
  channelLabel: string;
  liveLabel: string;
  commandFromLabel: string;
  replyToBuyerLabel: string;
  outcomeBadge: string;
}

/**
 * Pure-RSC hero device. A phone-shaped frame carrying the WhatsApp command
 * channel preview: buyer asks, Realtor pings the agent privately, the agent
 * answers in plain language, Realtor replies to the buyer.
 */
export function HeroChat(props: HeroChatProps) {
  return (
    <div
      data-testid="hero-chat"
      className="relative mx-auto w-full max-w-[380px] min-w-0 overflow-x-clip"
    >
      {/* Device frame */}
      <div className="relative min-w-0 rounded-3xl border border-white/[0.08] bg-canvas p-2">
        <div className="relative min-w-0 overflow-hidden rounded-2xl bg-surface">
          {/* Notch */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute left-1/2 top-2 z-10 h-5 w-24 -translate-x-1/2 rounded-full bg-canvas"
          />

          {/* Chat header */}
          <div className="flex items-center gap-3 border-b border-white/[0.08] bg-surface-elevated px-4 pb-3 pt-10">
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sand-300/15 font-display text-sm font-semibold text-sand-100"
            >
              R
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-sm font-semibold text-neutral-50">
                {props.channelLabel}
              </div>
              <div className="flex items-center gap-1.5 text-xs text-neutral-300">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400"
                />
                <span className="truncate">{props.liveLabel}</span>
              </div>
            </div>
            <span className="shrink-0 font-mono text-xs tabular-nums text-neutral-400">
              {props.ts}
            </span>
          </div>

          {/* Thread */}
          <div className="flex flex-col gap-3 px-4 pb-5 pt-4">
            <div className="flex">
              <div className="min-w-0 max-w-[88%] rounded-2xl rounded-tl-sm border border-white/[0.08] bg-surface-elevated px-3 py-2.5">
                <div className="text-xs font-medium text-neutral-300">
                  {props.agentName} · {props.context}
                </div>
                <p className="mt-1 break-words text-sm leading-snug text-neutral-100">
                  {props.buyer}
                </p>
              </div>
            </div>

            <div className="flex">
              <div className="min-w-0 max-w-[92%] rounded-2xl rounded-tl-sm border border-sand-300/25 bg-sand-300/[0.08] px-3 py-2.5">
                <div className="text-xs font-medium text-sand-200">
                  {props.commandFromLabel}
                </div>
                <p className="mt-1 break-words text-sm leading-snug text-neutral-100">
                  {props.command}
                </p>
              </div>
            </div>

            <div className="flex justify-end">
              <div className="min-w-0 max-w-[80%] rounded-2xl rounded-tr-sm bg-sand-100 px-3 py-2.5 text-neutral-950">
                <p className="break-words text-sm font-medium leading-snug">
                  {props.agentReply}
                </p>
              </div>
            </div>

            <div className="flex">
              <div className="inline-flex items-center gap-2 rounded-2xl rounded-tl-sm border border-white/[0.08] bg-surface-elevated px-3.5 py-2.5">
                <span className="text-xs font-medium text-neutral-300">
                  {props.replyToBuyerLabel}
                </span>
                <span className="flex items-center gap-1" aria-hidden="true">
                  <span className="block h-1.5 w-1.5 rounded-full bg-neutral-400/50" />
                  <span className="block h-1.5 w-1.5 rounded-full bg-neutral-400/75" />
                  <span className="block h-1.5 w-1.5 rounded-full bg-neutral-300" />
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Outcome badge below device frame */}
      <div className="mt-4 flex justify-center">
        <div className="inline-flex items-center gap-2 rounded-md border border-emerald-400/30 bg-emerald-400/[0.08] px-3 py-1.5">
          <span
            aria-hidden="true"
            className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-400/20 text-emerald-200"
          >
            <Check size={10} weight="bold" />
          </span>
          <span className="text-xs font-medium text-emerald-100">
            {props.outcomeBadge}
          </span>
        </div>
      </div>
    </div>
  );
}
