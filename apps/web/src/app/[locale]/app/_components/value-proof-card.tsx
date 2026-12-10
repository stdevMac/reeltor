import {
  INDUSTRY_FIRST_RESPONSE_SECONDS,
  durationUnit,
  resolvedWithoutYouPct,
  type HandledWithoutYou,
  type SpeedToLead,
} from '@reeltor/db';
import { APP_CARD, APP_EYEBROW } from '@/components/app-chrome';

export interface ValueProofLabels {
  title: string;
  since: string;
  speedTitle: string;
  speedAi: string;
  speedHuman: string;
  speedIndustry: string;
  speedNoData: string;
  enquiries: string;
  resolved: string;
  offHours: string;
  viewings: string;
  unit: { seconds: string; minutes: string; hours: string };
  /** Shown instead of the stat grid when nothing has been measured yet. */
  empty?: string;
}

function fmtDuration(seconds: number, labels: ValueProofLabels, locale: string): string {
  const { unit, value } = durationUnit(seconds);
  const n = (() => {
    try {
      return new Intl.NumberFormat(locale).format(value);
    } catch {
      return String(value);
    }
  })();
  return labels.unit[unit].replace('{value}', n);
}

/**
 * The AI works while the agent sleeps, so from the agent's seat nothing
 * happened. This card is the receipt: a speed-to-lead comparison drawn as
 * bars against the industry benchmark, plus what was handled without them.
 * Server component: no client JS.
 */
export function ValueProofCard({
  locale,
  labels,
  speed,
  stats,
}: {
  locale: string;
  labels: ValueProofLabels;
  speed: SpeedToLead;
  stats: HandledWithoutYou;
}) {
  const fmtInt = (n: number) => {
    try {
      return new Intl.NumberFormat(locale).format(n);
    } catch {
      return String(n);
    }
  };

  const noSpeed = speed.aiMedianSeconds === null && speed.humanMedianSeconds === null;
  const noStats =
    stats.enquiries === 0 &&
    stats.resolvedWithoutAgent === 0 &&
    stats.answeredOffHours === 0 &&
    stats.viewingsBooked === 0;

  // Bars are proportional on a log scale so a 2 s AI reply is still visible
  // next to a 15 h benchmark instead of collapsing to zero width.
  const max = Math.max(
    INDUSTRY_FIRST_RESPONSE_SECONDS,
    speed.aiMedianSeconds ?? 0,
    speed.humanMedianSeconds ?? 0,
  );
  const width = (s: number) => {
    const pct = (Math.log10(s + 1) / Math.log10(max + 1)) * 100;
    return `${Math.max(4, Math.min(100, pct)).toFixed(1)}%`;
  };

  const bars: { label: string; seconds: number; tone: 'ai' | 'you' | 'industry' }[] = [];
  if (speed.aiMedianSeconds !== null) {
    bars.push({ label: labels.speedAi, seconds: speed.aiMedianSeconds, tone: 'ai' });
  }
  if (speed.humanMedianSeconds !== null) {
    bars.push({ label: labels.speedHuman, seconds: speed.humanMedianSeconds, tone: 'you' });
  }
  bars.push({
    label: labels.speedIndustry,
    seconds: INDUSTRY_FIRST_RESPONSE_SECONDS,
    tone: 'industry',
  });

  return (
    <section className={APP_CARD}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="font-display text-lg font-semibold tracking-tight text-neutral-50">
          {labels.title}
        </h2>
        <span className="text-xs text-neutral-400">{labels.since}</span>
      </div>

      {noSpeed && noStats && labels.empty ? (
        <p className="mt-4 max-w-[58ch] text-sm leading-relaxed text-neutral-400">
          {labels.empty}
        </p>
      ) : (
        <div className="mt-6 grid grid-cols-1 gap-8 md:grid-cols-[1.2fr_1fr] md:gap-10">
          <div>
            <div className={`${APP_EYEBROW} text-sand-200`}>
              {labels.speedTitle}
            </div>
            {noSpeed ? (
              <p className="mt-3 text-sm text-neutral-400">{labels.speedNoData}</p>
            ) : (
              <ul className="mt-4 space-y-3.5">
                {bars.map((b) => (
                  <li key={b.tone}>
                    <div className="flex items-baseline justify-between gap-3 text-xs">
                      <span className={b.tone === 'ai' ? 'font-medium text-neutral-100' : 'text-neutral-400'}>
                        {b.label}
                      </span>
                      <span
                        className={
                          'font-display tabular-nums tracking-tight ' +
                          (b.tone === 'ai'
                            ? 'text-xl font-semibold text-sand-100'
                            : 'text-sm text-neutral-300')
                        }
                      >
                        {fmtDuration(b.seconds, labels, locale)}
                      </span>
                    </div>
                    <div
                      aria-hidden="true"
                      className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-surface-elevated"
                    >
                      <div
                        className={
                          'h-full rounded-full ' +
                          (b.tone === 'ai'
                            ? 'bg-sand-200'
                            : b.tone === 'you'
                              ? 'bg-neutral-400'
                              : 'bg-neutral-600')
                        }
                        style={{ width: width(b.seconds) }}
                      />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <dl className="grid grid-cols-2 gap-3">
            <Stat label={labels.enquiries} value={fmtInt(stats.enquiries)} />
            <Stat label={labels.resolved} value={`${resolvedWithoutYouPct(stats)}%`} strong />
            <Stat label={labels.offHours} value={fmtInt(stats.answeredOffHours)} strong />
            <Stat label={labels.viewings} value={fmtInt(stats.viewingsBooked)} />
          </dl>
        </div>
      )}
    </section>
  );
}

function Stat({ label, value, strong = false }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex flex-col rounded-xl bg-surface-elevated px-4 py-3">
      <dt className="order-2 mt-1 text-xs leading-snug text-neutral-400">{label}</dt>
      <dd
        className={
          'order-1 font-display tracking-tighter tabular-nums ' +
          (strong ? 'text-2xl font-semibold text-sand-100' : 'text-xl font-semibold text-neutral-100')
        }
      >
        {value}
      </dd>
    </div>
  );
}
