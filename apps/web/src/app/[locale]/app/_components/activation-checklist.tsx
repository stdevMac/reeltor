'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  ArrowSquareOut,
  CheckCircle,
  Circle,
  CaretRight,
  X,
} from '@phosphor-icons/react';
import type { ActivationState } from '@/lib/activation';
import { ActivationCelebration } from './activation-celebration';

interface RowLabel {
  title: string;
  description: string;
}

interface ChecklistLabels {
  title: string;
  progress: string;
  statusDone: string;
  statusTodo: string;
  profile: RowLabel;
  personalWhatsapp: RowLabel;
  sameNumberNote?: string;
  listing: RowLabel;
  workWhatsapp: RowLabel;
  testStorefront?: RowLabel;
  celebrationTitle: string;
  celebrationBody: string;
  celebrationDismiss: string;
  dismissChecklist?: string;
  nextStep?: string;
  continueLabel?: string;
}

interface Props {
  state: ActivationState;
  labels: ChecklistLabels;
  locale: string;
  userId: string;
  /** When false ($0 default WA_TRANSPORT=disabled), swap forced WhatsApp steps for Web Chat / Storefront test. */
  whatsappEnabled?: boolean;
  /** Live storefront or listing URL to test 2-way Web Chat in one click. */
  storefrontHref?: string | null;
  /** True once at least one conversation exists (marks the storefront test milestone done). */
  hasConversations?: boolean;
}

const TITLE_ID = 'activation-checklist-title';

function dismissStorageKey(userId: string): string {
  return `reeltor:activation-checklist-dismissed:${userId}`;
}

function storefrontTestedStorageKey(userId: string): string {
  return `reeltor:storefront-tested:${userId}`;
}

export function ActivationChecklist({
  state,
  labels,
  locale,
  userId,
  whatsappEnabled = true,
  storefrontHref = null,
  hasConversations = false,
}: Props) {
  const [dismissed, setDismissed] = useState(false);
  const [storefrontClicked, setStorefrontClicked] = useState(false);

  useEffect(() => {
    try {
      if (window.localStorage.getItem(dismissStorageKey(userId)) === '1') {
        setDismissed(true);
      }
      if (window.localStorage.getItem(storefrontTestedStorageKey(userId)) === '1') {
        setStorefrontClicked(true);
      }
    } catch {
      // ignore storage errors
    }
  }, [userId]);

  const storefrontDone = hasConversations || storefrontClicked;

  const rows: Array<{
    key: string;
    done: boolean;
    href: string;
    external?: boolean;
    onClick?: () => void;
    label: RowLabel;
  }> = whatsappEnabled
    ? [
        {
          key: 'profile',
          done: state.profile,
          href: `/${locale}/app/onboarding/interview`,
          label: labels.profile,
        },
        {
          key: 'personalWhatsapp',
          done: state.personalWhatsapp && !state.sameNumber,
          href: `/${locale}/app/whatsapp`,
          label: labels.personalWhatsapp,
        },
        {
          key: 'workWhatsapp',
          done: state.workWhatsapp,
          href: `/${locale}/app/whatsapp`,
          label: labels.workWhatsapp,
        },
        {
          key: 'listing',
          done: state.listing,
          href: state.latestListingId
            ? `/${locale}/app/listings/${state.latestListingId}`
            : `/${locale}/app/listings/new`,
          label: labels.listing,
        },
      ]
    : [
        {
          key: 'profile',
          done: state.profile,
          href: `/${locale}/app/onboarding/interview`,
          label: labels.profile,
        },
        {
          key: 'listing',
          done: state.listing,
          href: state.latestListingId
            ? `/${locale}/app/listings/${state.latestListingId}`
            : `/${locale}/app/listings/new`,
          label: labels.listing,
        },
        ...(labels.testStorefront
          ? [
              {
                key: 'testStorefront',
                done: storefrontDone,
                href: storefrontHref ?? `/${locale}/app/listings/new`,
                external: Boolean(storefrontHref),
                onClick: storefrontHref
                  ? () => {
                      setStorefrontClicked(true);
                      try {
                        window.localStorage.setItem(storefrontTestedStorageKey(userId), '1');
                      } catch {
                        // ignore
                      }
                    }
                  : undefined,
                label: labels.testStorefront,
              },
            ]
          : []),
      ];

  const doneCount = rows.filter((r) => r.done).length;
  const allComplete = whatsappEnabled ? state.complete : doneCount === rows.length;

  if (allComplete) {
    return (
      <ActivationCelebration
        userId={userId}
        title={labels.celebrationTitle}
        body={labels.celebrationBody}
        dismissLabel={labels.celebrationDismiss}
      />
    );
  }

  if (dismissed) return null;

  const statusLabels = { done: labels.statusDone, todo: labels.statusTodo };
  const next = rows.find((r) => !r.done) ?? null;
  const pct = rows.length === 0 ? 100 : Math.round((doneCount / rows.length) * 100);

  function handleDismiss() {
    setDismissed(true);
    try {
      window.localStorage.setItem(dismissStorageKey(userId), '1');
    } catch {
      // ignore
    }
  }

  return (
    <section
      aria-labelledby={TITLE_ID}
      data-testid="activation-checklist"
      className="relative overflow-hidden rounded-[24px] border border-sand-300/25 bg-[linear-gradient(180deg,rgba(214,176,98,0.07),rgba(214,176,98,0.015))] p-5 md:p-6"
    >
      <div className="grid gap-6 md:grid-cols-[1.1fr_1fr] md:gap-10">
        <div>
          <header className="flex items-center justify-between gap-3">
            <h2
              id={TITLE_ID}
              className="text-[12px] font-semibold uppercase tracking-[0.08em] text-sand-200"
            >
              {labels.title}
            </h2>
            <div className="flex items-center gap-2.5">
              <span className="text-[12px] font-medium tabular-nums text-neutral-300">
                <span aria-hidden="true">
                  {doneCount}/{rows.length}
                </span>
                <span className="sr-only">{labels.progress}</span>
              </span>
              <button
                type="button"
                onClick={handleDismiss}
                aria-label={labels.dismissChecklist ?? labels.celebrationDismiss}
                className="inline-flex h-7 w-7 items-center justify-center rounded-full text-neutral-400 transition hover:bg-white/[0.06] hover:text-neutral-100"
              >
                <X size={14} />
              </button>
            </div>
          </header>

          <div className="mt-3 flex items-center gap-3">
            <ProgressTrack done={doneCount} total={rows.length} />
            <span aria-hidden="true" className="text-[12px] tabular-nums text-neutral-400">
              {pct}%
            </span>
          </div>

          {next && labels.nextStep && (
            <div className="mt-5">
              <p className="text-[11.5px] font-medium uppercase tracking-[0.08em] text-neutral-500">
                {labels.nextStep}
              </p>
              <h3 className="font-display mt-1.5 text-[22px] font-semibold leading-tight tracking-tight text-neutral-50 md:text-[24px]">
                {next.label.title}
              </h3>
              <p className="mt-1.5 max-w-[46ch] text-[13.5px] leading-relaxed text-neutral-300">
                {next.label.description}
              </p>
              {next.external ? (
                <a
                  href={next.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={next.onClick}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-sand-200 px-4 py-2 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition hover:bg-sand-100 active:scale-[0.98]"
                >
                  {labels.continueLabel ?? labels.nextStep}
                  <ArrowSquareOut size={14} weight="bold" aria-hidden="true" />
                </a>
              ) : (
                <Link
                  href={next.href}
                  onClick={next.onClick}
                  className="mt-4 inline-flex items-center gap-2 rounded-full bg-sand-200 px-4 py-2 text-[13.5px] font-medium text-neutral-950 shadow-[inset_0_1px_0_rgba(255,255,255,0.5)] transition hover:bg-sand-100 active:scale-[0.98]"
                >
                  {labels.continueLabel ?? labels.nextStep}
                  <ArrowRight size={14} weight="bold" aria-hidden="true" />
                </Link>
              )}
            </div>
          )}

          {whatsappEnabled && state.sameNumber && labels.sameNumberNote && (
            <p
              data-testid="activation-same-number"
              className="mt-4 rounded-xl border border-amber-400/25 bg-amber-500/[0.05] px-3 py-2.5 text-[12.5px] leading-relaxed text-amber-100"
            >
              {labels.sameNumberNote}
            </p>
          )}
        </div>

        <ul className="divide-y divide-white/[0.05] rounded-[18px] border border-white/[0.06] bg-canvas/40 px-4">
          {rows.map((row) => (
            <li key={row.key}>
              {row.done ? (
                <div className="py-3">
                  <Row done labels={row.label} status={statusLabels} />
                </div>
              ) : row.external ? (
                <a
                  href={row.href}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={row.onClick}
                  className="group -mx-2 block rounded-lg px-2 py-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-200/60 hover:bg-white/[0.03]"
                >
                  <Row done={false} labels={row.label} status={statusLabels} />
                </a>
              ) : (
                <Link
                  href={row.href}
                  onClick={row.onClick}
                  className="group -mx-2 block rounded-lg px-2 py-3 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-200/60 hover:bg-white/[0.03]"
                >
                  <Row done={false} labels={row.label} status={statusLabels} />
                </Link>
              )}
            </li>
          ))}
        </ul>
      </div>
    </section>
  );
}

function ProgressTrack({ done, total }: { done: number; total: number }) {
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);
  return (
    <div
      aria-hidden="true"
      className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]"
    >
      <div
        className="h-full rounded-full bg-sand-200 transition-[width] duration-500 ease-out"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}

function Row({
  done,
  labels,
  status,
}: {
  done: boolean;
  labels: RowLabel;
  status: { done: string; todo: string };
}) {
  return (
    <div className="flex items-center gap-4">
      {done ? (
        <CheckCircle
          size={20}
          weight="fill"
          className="shrink-0 text-emerald-300"
          aria-hidden="true"
        />
      ) : (
        <Circle
          size={20}
          weight="regular"
          className="shrink-0 text-neutral-500 transition-colors group-hover:text-neutral-300"
          aria-hidden="true"
        />
      )}
      <div className="min-w-0 flex-1">
        <div
          className={
            'text-[14px] font-medium ' +
            (done ? 'text-neutral-500 line-through decoration-white/20' : 'text-neutral-50')
          }
        >
          {labels.title}
          <span className="sr-only">, {done ? status.done : status.todo}</span>
        </div>
        {!done && (
          <div className="mt-0.5 text-[12.5px] text-neutral-400">
            {labels.description}
          </div>
        )}
      </div>
      {!done && (
        <CaretRight
          size={14}
          weight="bold"
          aria-hidden="true"
          className="shrink-0 text-neutral-500 transition-transform duration-200 group-hover:translate-x-0.5 group-hover:text-sand-200"
        />
      )}
    </div>
  );
}
