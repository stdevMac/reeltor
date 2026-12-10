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
 * channel loop: buyer asks, Realtor pings the agent privately, the agent
 * answers in plain language, Realtor replies to the buyer. Entry stagger is
 * CSS via `.hero-loop`; the perpetual typing dots loop via `.dot-bounce`. No
 * framer-motion, so the hero stays SSR-faithful and never paints blank.
 */
export function HeroChat(props: HeroChatProps) {
  return (
    // overflow-x-clip contains the decorative halo so negative insets never
    // push page scrollWidth past the viewport on 320px screens.
    <div
      data-testid="hero-chat"
      className="relative mx-auto w-full max-w-[380px] min-w-0 overflow-x-clip"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-x-10 -top-10 bottom-6 -z-10 rounded-[80px] bg-[radial-gradient(55%_50%_at_50%_35%,rgba(214,176,98,0.14),transparent_72%)]"
      />

      {/* Device frame */}
      <div className="relative min-w-0 rounded-[38px] border border-white/[0.09] bg-[#0d0d0d] p-[7px] shadow-[0_40px_80px_-30px_rgba(0,0,0,0.9),inset_0_1px_0_rgba(255,255,255,0.06)]">
        <div className="relative min-w-0 overflow-hidden rounded-[31px] bg-surface">
          {/* Notch */}
          <div
            aria-hidden="true"
            className="absolute left-1/2 top-2 z-10 h-[22px] w-[96px] -translate-x-1/2 rounded-full bg-[#0d0d0d]"
          />

          {/* Chat header */}
          <div className="flex items-center gap-3 border-b border-white/[0.06] bg-surface-elevated/80 px-4 pb-3 pt-10">
            <span
              aria-hidden="true"
              className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-sand-300/15 font-display text-[14px] font-semibold text-sand-100"
            >
              R
            </span>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[13px] font-semibold text-neutral-50">
                {props.channelLabel}
              </div>
              <div className="flex items-center gap-1.5 text-[11px] text-neutral-300">
                <span
                  aria-hidden="true"
                  className="inline-block h-1.5 w-1.5 rounded-full bg-emerald-400"
                />
                <span className="truncate">{props.liveLabel}</span>
              </div>
            </div>
            <span className="shrink-0 text-[11px] tabular-nums text-neutral-400">
              {props.ts}
            </span>
          </div>

          {/* Thread */}
          <div className="flex flex-col gap-3 px-3.5 pb-5 pt-4 sm:px-4">
            <div className="hero-loop flex" style={{ animationDelay: '0.4s' }}>
              <div className="min-w-0 max-w-[88%] rounded-[16px] rounded-tl-[5px] border border-white/[0.06] bg-white/[0.04] px-3 py-2.5">
                <div className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-neutral-300">
                  {props.agentName} · {props.context}
                </div>
                <p className="mt-1 break-words text-[13.5px] leading-snug text-neutral-100">
                  {props.buyer}
                </p>
              </div>
            </div>

            <div className="hero-loop flex" style={{ animationDelay: '1.4s' }}>
              <div className="min-w-0 max-w-[92%] rounded-[16px] rounded-tl-[5px] border border-sand-300/30 bg-sand-300/[0.07] px-3 py-2.5">
                <div className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-sand-200">
                  {props.commandFromLabel}
                </div>
                <p className="mt-1 break-words text-[13px] leading-snug text-neutral-100">
                  {props.command}
                </p>
              </div>
            </div>

            <div
              className="hero-loop flex justify-end"
              style={{ animationDelay: '2.4s' }}
            >
              <div className="min-w-0 max-w-[80%] rounded-[16px] rounded-tr-[5px] bg-sand-100 px-3 py-2.5 text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.6)]">
                <p className="break-words text-[13.5px] font-medium leading-snug">
                  {props.agentReply}
                </p>
              </div>
            </div>

            <div className="hero-loop flex" style={{ animationDelay: '3.4s' }}>
              <div className="inline-flex items-center gap-2 rounded-[16px] rounded-tl-[5px] border border-white/[0.06] bg-white/[0.04] px-3.5 py-2.5">
                <span className="text-[10.5px] font-medium uppercase tracking-[0.06em] text-neutral-300">
                  {props.replyToBuyerLabel}
                </span>
                <span className="flex items-center gap-1">
                  <Dot delay={0} />
                  <Dot delay={0.18} />
                  <Dot delay={0.36} />
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Outcome badge floats over the device foot */}
      <div className="mt-4 flex justify-center">
        <div
          className="hero-loop inline-flex items-center gap-2 rounded-full border border-emerald-400/30 bg-emerald-400/[0.08] px-3.5 py-1.5"
          style={{ animationDelay: '4.2s' }}
        >
          <span
            aria-hidden="true"
            className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-emerald-400/20 text-[10px] font-bold text-emerald-200"
          >
            ✓
          </span>
          <span className="text-[11.5px] font-medium text-emerald-100">
            {props.outcomeBadge}
          </span>
        </div>
      </div>
    </div>
  );
}

function Dot({ delay }: { delay: number }) {
  return (
    <span
      aria-hidden="true"
      className="dot-bounce block h-1.5 w-1.5 rounded-full bg-neutral-400"
      style={delay > 0 ? { animationDelay: `${delay}s` } : undefined}
    />
  );
}
