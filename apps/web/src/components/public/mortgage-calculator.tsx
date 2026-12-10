'use client';

import { useMemo, useState } from 'react';
// Use the shared money renderer (the dependency-free /money subpath — this is a
// client component) so amounts read "ARS 1.200" / "USD 1.200" matching the
// listing price above, never an ambiguous bare '$' (Intl style:'currency').
import { formatMoney } from '@reeltor/listings/money';
import { LISTING_CARD, LISTING_EYEBROW } from '@/components/public/listing-chrome';
export { supportsMortgageEstimate } from '@/lib/mortgage-estimate';

interface MortgageCalculatorProps {
  priceCents: number;
  currency: string;
  locale: string;
  labels: {
    downPayment: string;
    interestRate: string;
    termYears: string;
    monthlyPayment: string;
    totalInterest: string;
    loanAmount: string;
    years: string;
  };
}

const DEFAULT_DOWN_PCT = 20;
const DEFAULT_RATE = 6.5;
const DEFAULT_TERM_YEARS = 30;

/**
 * US-style amortizing mortgage defaults (6.5% / 30y) are only honest for
 * hard-currency markets where that product shape is common. Showing them on
 * ARS/BRL sale prices produces absurd monthly figures and erodes buyer trust
 * on LATAM listings (live demo: ARS 24.5M → "ARS 123,885/mo" at US rates).
 */
/**
 * Standard amortizing-loan formula. Returns the monthly payment for the
 * given principal, annual rate (percent), and term (years). Falls back to
 * straight-line repayment when the rate is zero (avoids divide-by-zero).
 */
function monthlyPayment(
  principalCents: number,
  annualRatePct: number,
  termYears: number,
): number {
  if (principalCents <= 0 || termYears <= 0) return 0;
  const months = termYears * 12;
  if (annualRatePct === 0) return principalCents / months;
  const r = annualRatePct / 100 / 12;
  const factor = Math.pow(1 + r, months);
  return (principalCents * r * factor) / (factor - 1);
}

export function MortgageCalculator({
  priceCents,
  currency,
  locale,
  labels,
}: MortgageCalculatorProps) {
  const [downPct, setDownPct] = useState(DEFAULT_DOWN_PCT);
  const [rate, setRate] = useState(DEFAULT_RATE);
  const [years, setYears] = useState(DEFAULT_TERM_YEARS);

  const { monthly, totalInterest, principalCents } = useMemo(() => {
    const down = Math.round((priceCents * downPct) / 100);
    const principal = priceCents - down;
    const m = monthlyPayment(principal, rate, years);
    const total = m * years * 12;
    return {
      monthly: m,
      totalInterest: Math.max(0, total - principal),
      principalCents: principal,
    };
  }, [priceCents, downPct, rate, years]);

  return (
    <div className={LISTING_CARD}>
      <div className="grid grid-cols-1 gap-5 md:grid-cols-3">
        <SliderField
          label={labels.downPayment}
          suffix="%"
          value={downPct}
          min={0}
          max={70}
          step={1}
          onChange={setDownPct}
        />
        <SliderField
          label={labels.interestRate}
          suffix="%"
          value={rate}
          min={0}
          max={20}
          step={0.1}
          onChange={setRate}
        />
        <SliderField
          label={labels.termYears}
          suffix={` ${labels.years}`}
          value={years}
          min={5}
          max={40}
          step={1}
          onChange={setYears}
        />
      </div>

      <div className="mt-5 grid grid-cols-1 gap-3 border-t border-white/[0.06] pt-5 md:grid-cols-2 md:items-baseline md:justify-between">
        <div>
          <div className="text-xs font-medium text-sand-200">
            {labels.monthlyPayment}
          </div>
          <div className="mt-1 font-display text-3xl font-semibold tabular-nums tracking-tight text-neutral-50">
            {formatMoney(Math.round(monthly), currency, locale)}
          </div>
        </div>
        <div className="space-y-1 text-sm text-neutral-400 md:text-right">
          <div>
            {labels.totalInterest}:{' '}
            <span className="font-mono tabular-nums text-neutral-200">
              {formatMoney(Math.round(totalInterest), currency, locale)}
            </span>
          </div>
          <div className="text-xs text-neutral-400">
            {labels.loanAmount}:{' '}
            <span className="font-mono tabular-nums text-neutral-300">
              {formatMoney(principalCents, currency, locale)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}

interface SliderFieldProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step: number;
  suffix?: string;
  onChange: (n: number) => void;
}

function SliderField({
  label,
  value,
  min,
  max,
  step,
  suffix,
  onChange,
}: SliderFieldProps) {
  const display = `${Number.isInteger(value) ? value : value.toFixed(1)}${suffix ?? ''}`;
  return (
    <label className="block">
      <div className="flex items-baseline justify-between gap-2">
        <span className={LISTING_EYEBROW}>
          {label}
        </span>
        <span className="font-mono text-sm tabular-nums text-neutral-100">
          {display}
        </span>
      </div>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        // Native range inputs announce only the raw number; give the slider
        // an explicit name and a human-readable value (e.g. "20%", "30 years")
        // so screen-reader users hear what they're adjusting.
        aria-label={label}
        aria-valuetext={display}
        onChange={(e) => onChange(Number(e.target.value))}
        className="mt-2.5 w-full cursor-pointer rounded accent-sand-200 outline-none focus-visible:ring-2 focus-visible:ring-sand-300/60 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
      />
    </label>
  );
}
