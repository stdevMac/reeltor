import Link from 'next/link';
import type { LeadStage } from '@reeltor/db';
import { LEAD_STAGES } from '@reeltor/db';
import { APP_EYEBROW } from '@/components/app-chrome';

type Sort = 'recency' | 'budget';

export interface FilterChipBarProps {
  locale: string;
  q: string;
  state?: 'soft' | 'qualified';
  stage?: LeadStage;
  temp?: 'hot' | 'warm' | 'cold';
  hasBudget: boolean;
  dormant?: boolean;
  sort: Sort;
  labels: {
    state: string;
    stage: string;
    temp: string;
    hasBudget: string;
    dormant?: string;
    sort: string;
    sortRecency: string;
    sortBudget: string;
    clearFilters: string;
    stateSoft: string;
    stateQualified: string;
    tempHot: string;
    tempWarm: string;
    tempCold: string;
    stageLabels: Record<LeadStage, string>;
  };
}

const BASE_CHIP =
  // RESP (mobile audit #13): min-h-[44px] touch target (was ~24px).
  'inline-flex min-h-[44px] items-center rounded-full border px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.14em] transition';
const ON = 'border-sand-300/60 bg-sand-300/[0.10] text-sand-100';
const OFF = 'border-white/10 bg-white/[0.02] text-neutral-400 hover:border-white/20';

type BaseParams = {
  q: string;
  state?: string;
  stage?: string;
  temp?: string;
  hasBudget: boolean;
  dormant?: boolean;
  sort: Sort;
};

function buildHref(
  locale: string,
  base: BaseParams,
  patch: Partial<BaseParams>,
): string {
  const params = new URLSearchParams();
  if (base.q) params.set('q', base.q);
  const state = 'state' in patch ? patch.state : base.state;
  const stage = 'stage' in patch ? patch.stage : base.stage;
  const temp = 'temp' in patch ? patch.temp : base.temp;
  const hasBudget = 'hasBudget' in patch ? patch.hasBudget : base.hasBudget;
  const dormant = 'dormant' in patch ? patch.dormant : base.dormant;
  const sort = patch.sort ?? base.sort;
  if (state) params.set('state', state);
  if (stage) params.set('stage', stage);
  if (temp) params.set('temp', temp);
  if (hasBudget) params.set('hasBudget', '1');
  if (dormant) params.set('dormant', '1');
  if (sort && sort !== 'recency') params.set('sort', sort);
  const qs = params.toString();
  return `/${locale}/app/leads${qs ? `?${qs}` : ''}`;
}

export function FilterChipBar(props: FilterChipBarProps) {
  const { locale, labels } = props;
  const base: BaseParams = {
    q: props.q,
    state: props.state,
    stage: props.stage,
    temp: props.temp,
    hasBudget: props.hasBudget,
    dormant: props.dormant,
    sort: props.sort,
  };
  const isFiltered = !!(
    props.state ||
    props.stage ||
    props.temp ||
    props.hasBudget ||
    props.dormant
  );

  const tempChip = (value: 'hot' | 'warm' | 'cold', label: string) => (
    <Link
      key={value}
      href={buildHref(locale, base, { temp: props.temp === value ? undefined : value })}
      className={`${BASE_CHIP} ${props.temp === value ? ON : OFF}`}
    >
      {label}
    </Link>
  );
  const stateChip = (value: 'soft' | 'qualified', label: string) => (
    <Link
      key={value}
      href={buildHref(locale, base, { state: props.state === value ? undefined : value })}
      className={`${BASE_CHIP} ${props.state === value ? ON : OFF}`}
    >
      {label}
    </Link>
  );
  const stageChip = (value: LeadStage) => (
    <Link
      key={value}
      href={buildHref(locale, base, {
        stage: props.stage === value ? undefined : value,
      })}
      className={`${BASE_CHIP} ${props.stage === value ? ON : OFF}`}
    >
      {labels.stageLabels[value]}
    </Link>
  );

  return (
    // Grouped into labelled zones (Temp / State / Stage / Sort) instead of one
    // flat row of chips. Mirrors the listings toolbar.
    <div
      className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-3"
      data-testid="filter-chip-bar"
    >
      <Zone label={labels.temp}>
        {tempChip('hot', labels.tempHot)}
        {tempChip('warm', labels.tempWarm)}
        {tempChip('cold', labels.tempCold)}
      </Zone>

      <Divider />

      <Zone label={labels.state}>
        {stateChip('soft', labels.stateSoft)}
        {stateChip('qualified', labels.stateQualified)}
        {/* Boolean attribute filter — distinct from the state chips: a leading
            check signals it's a yes/no toggle, not one of a set. */}
        <Link
          href={buildHref(locale, base, { hasBudget: !props.hasBudget })}
          className={`${BASE_CHIP} ${props.hasBudget ? ON : OFF}`}
        >
          {props.hasBudget ? '✓ ' : ''}
          {labels.hasBudget}
        </Link>
        {labels.dormant && (
          <Link
            href={buildHref(locale, base, { dormant: !props.dormant })}
            className={`${BASE_CHIP} ${props.dormant ? ON : OFF}`}
          >
            {props.dormant ? '✓ ' : ''}
            {labels.dormant}
          </Link>
        )}
      </Zone>

      <Divider />

      <Zone label={labels.stage}>
        {LEAD_STAGES.map((stage) => stageChip(stage))}
      </Zone>

      <Divider />

      {/* Sort is a 2-way selector, not an on/off filter. Always render it
          active and show the CURRENTLY-applied order ("Ordenar: Reciente" /
          "Ordenar: Presupuesto"), so the label no longer contradicts the
          behaviour — previously the chip read "Reciente" while linking to
          ?sort=budget (R6). Clicking toggles to the other order. */}
      <Link
        href={buildHref(locale, base, { sort: props.sort === 'budget' ? 'recency' : 'budget' })}
        className={`${BASE_CHIP} inline-flex items-center gap-1 ${ON}`}
      >
        <span aria-hidden="true">⇅</span>
        {labels.sort}: {props.sort === 'budget' ? labels.sortBudget : labels.sortRecency}
      </Link>

      {isFiltered && (
        <Link href={`/${locale}/app/leads${props.q ? `?q=${encodeURIComponent(props.q)}` : ''}`} className={`${BASE_CHIP} ${OFF}`}>
          {labels.clearFilters}
        </Link>
      )}
    </div>
  );
}

/** A labelled cluster of related filter chips. */
function Zone({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <span className={`mr-0.5 ${APP_EYEBROW} text-neutral-500`}>
        {label}
      </span>
      {children}
    </div>
  );
}

/** Vertical rule separating filter zones (collapses to nothing on wrap). */
function Divider() {
  return (
    <span
      aria-hidden="true"
      className="hidden h-4 w-px bg-white/10 sm:inline-block"
    />
  );
}
