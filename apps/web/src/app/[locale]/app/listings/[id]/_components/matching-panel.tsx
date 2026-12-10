"use client";

/**
 * Matching panel — per-row "Send first message" action.
 *
 * Each row shows a top-buyer score + state. When the agent clicks "Send
 * first message" a modal opens with the editable, locale-aware default
 * draft. On confirm, we POST to /api/listings/[id]/first-touch which:
 *   1. Re-validates the lead belongs to this agent (server-side).
 *   2. Ensures the conversations row exists.
 *   3. Publishes the OutboundCommand on Redis for the runner to send.
 *
 * The button is DISABLED with an explanatory tooltip when the agent's
 * WhatsApp session is not currently paired (no workJid or a non-null
 * lastDisconnectReason). Tracked here so we don't even open the modal
 * for a session that can't deliver.
 */

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";

import { firstTouchErrorLabel } from "../_first-touch-error";

export interface MatchingRow {
  leadId: string;
  buyerJid: string;
  buyerLabel: string;
  state: "qualified" | "soft";
  score: number;
  conversationId: string | null;
  defaultDraft: string;
}

export interface MatchingPanelLabels {
  qualified: string;
  soft: string;
  inboxCta: string;
  empty: string;
  emptyHint: string;
  sendCta: string;
  sendCtaDisabledTooltip: string;
  modalTitle: string;
  modalSubtitle: string;
  modalSendButton: string;
  modalCancelButton: string;
  modalSending: string;
  modalSent: string;
  modalError: string;
  modalErrorNotPaired: string;
  modalErrorUnauthorized: string;
  modalErrorInsufficientCredits: string;
  modalErrorCapReached: string;
  modalErrorPlanRequired: string;
  modalErrorTeamAccessRevoked: string;
  modalErrorTeamSubscriptionRequired: string;
  modalErrorOutsideWindow: string;
  upgradeCta: string;
}

export interface MatchingPanelProps {
  locale: string;
  listingId: string;
  rows: MatchingRow[];
  /** When true the agent's WhatsApp session is paired and can deliver. */
  whatsappPaired: boolean;
  labels: MatchingPanelLabels;
}

export function MatchingPanel(props: MatchingPanelProps) {
  const [openLeadId, setOpenLeadId] = useState<string | null>(null);
  if (props.rows.length === 0) {
    return (
      <div className="mt-5 rounded-2xl border border-white/[0.06] bg-white/[0.015] p-5 text-center">
        <span
          aria-hidden="true"
          className="font-mono text-[16px] text-sand-200/70"
        >
          ◐
        </span>
        <p className="mt-2 font-mono text-[12px] text-neutral-300">
          {props.labels.empty}
        </p>
        <p className="mt-2 text-[12.5px] leading-relaxed text-neutral-400">
          {props.labels.emptyHint}
        </p>
      </div>
    );
  }
  const openRow = openLeadId
    ? props.rows.find((r) => r.leadId === openLeadId)
    : null;
  return (
    <>
      <ul className="mt-5 space-y-2.5">
        {props.rows.map((row) => (
          <MatchingRowItem
            key={row.leadId}
            locale={props.locale}
            row={row}
            whatsappPaired={props.whatsappPaired}
            labels={props.labels}
            onOpen={() => setOpenLeadId(row.leadId)}
          />
        ))}
      </ul>
      {openRow && (
        <FirstTouchModal
          locale={props.locale}
          listingId={props.listingId}
          row={openRow}
          labels={props.labels}
          onClose={() => setOpenLeadId(null)}
        />
      )}
    </>
  );
}

function MatchingRowItem({
  locale,
  row,
  whatsappPaired,
  labels,
  onOpen,
}: {
  locale: string;
  row: MatchingRow;
  whatsappPaired: boolean;
  labels: MatchingPanelLabels;
  onOpen: () => void;
}) {
  const isQualified = row.state === "qualified";
  return (
    <li className="rounded-2xl border border-white/[0.06] bg-white/[0.015] p-4">
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate font-mono text-[12.5px] text-neutral-100">
            {row.buyerLabel}
          </div>
          <div className="mt-1 flex items-center gap-2 font-mono text-[10.5px] uppercase tracking-[0.16em]">
            <span
              className={
                isQualified
                  ? "rounded-full border border-sand-300/40 bg-sand-300/[0.08] px-1.5 py-px text-sand-100"
                  : "rounded-full border border-white/10 px-1.5 py-px text-neutral-400"
              }
            >
              {isQualified ? labels.qualified : labels.soft}
            </span>
            {row.conversationId && (
              <a
                href={`/${locale}/app/inbox/${row.conversationId}`}
                className="text-sand-200 hover:text-sand-100"
              >
                {labels.inboxCta}
              </a>
            )}
          </div>
        </div>
        <div className="text-right">
          <div className="font-mono text-[9.5px] uppercase tracking-[0.14em] text-neutral-500">
            Match
          </div>
          <div className="font-mono text-[18px] font-semibold tabular-nums text-neutral-50 leading-none">
            {row.score}
            <span className="text-[11px] font-normal text-neutral-400">
              /100
            </span>
          </div>
        </div>
      </div>
      <div className="mt-3 flex">
        <button
          type="button"
          onClick={whatsappPaired ? onOpen : undefined}
          disabled={!whatsappPaired}
          aria-disabled={!whatsappPaired}
          title={whatsappPaired ? undefined : labels.sendCtaDisabledTooltip}
          className={
            whatsappPaired
              ? "rounded-full border border-sand-300/40 bg-sand-300/[0.08] px-3 py-2 font-mono text-[10.5px] uppercase tracking-[0.16em] text-sand-100 transition hover:bg-sand-300/[0.16]"
              : "cursor-not-allowed rounded-full border border-white/10 bg-white/[0.02] px-3 py-2 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-400"
          }
        >
          {labels.sendCta}
        </button>
      </div>
    </li>
  );
}

function FirstTouchModal({
  locale,
  listingId,
  row,
  labels,
  onClose,
}: {
  locale: string;
  listingId: string;
  row: MatchingRow;
  labels: MatchingPanelLabels;
  onClose: () => void;
}) {
  const [text, setText] = useState(row.defaultDraft);
  const [error, setError] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  const close = (): void => {
    if (pending) return;
    onClose();
  };

  const send = (): void => {
    setError(null);
    setErrorCode(null);
    const trimmed = text.trim();
    if (trimmed.length === 0) {
      setError(labels.modalError);
      return;
    }
    startTransition(async () => {
      try {
        const res = await fetch(
          `/api/listings/${encodeURIComponent(listingId)}/first-touch`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              leadId: row.leadId,
              text: trimmed,
              locale,
            }),
          },
        );
        if (res.status === 200) {
          setSent(true);
          // Refresh the page so the new conversation row appears in
          // the matching panel's "Open thread" link.
          router.refresh();
          // Auto-close after a brief success state.
          setTimeout(() => {
            onClose();
          }, 1200);
          return;
        }
        const body = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        const code = body?.error ?? "unknown";
        setErrorCode(code);
        setError(firstTouchErrorLabel(code, labels));
      } catch {
        setError(labels.modalError);
      }
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-labelledby="first-touch-title"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4"
      onClick={close}
    >
      <div
        className="w-full max-w-[480px] rounded-[24px] border border-white/[0.08] bg-neutral-950 p-6 md:p-7"
        onClick={(e) => e.stopPropagation()}
      >
        <h3
          id="first-touch-title"
          className="font-display text-[20px] font-semibold leading-tight tracking-tight text-neutral-50"
        >
          {labels.modalTitle}
        </h3>
        <p className="mt-2 text-[13px] leading-relaxed text-neutral-400">
          {labels.modalSubtitle.replace("{buyer}", row.buyerLabel)}
        </p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          disabled={pending || sent}
          aria-label={labels.modalTitle}
          className="mt-4 w-full resize-y rounded-2xl border border-white/[0.08] bg-white/[0.02] p-3 font-mono text-[13px] leading-relaxed text-neutral-100 outline-none focus:border-sand-300/40"
        />
        {error && (
          <div
            role="alert"
            className="mt-3 rounded-xl border surface-error px-3 py-2 font-mono text-[11px]"
          >
            {error}
          </div>
        )}
        {sent && (
          <div
            role="status"
            className="mt-3 rounded-xl border surface-success px-3 py-2 font-mono text-[11px]"
          >
            {labels.modalSent}
          </div>
        )}
        <div className="mt-5 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={close}
            disabled={pending}
            className="font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-neutral-200 disabled:opacity-50"
          >
            {labels.modalCancelButton}
          </button>
          <button
            type="button"
            onClick={send}
            disabled={pending || sent}
            className="rounded-full border border-sand-300/40 bg-sand-300/[0.12] px-4 py-1.5 font-mono text-[11px] uppercase tracking-[0.16em] text-sand-100 transition hover:bg-sand-300/[0.22] disabled:cursor-wait disabled:opacity-60"
          >
            {pending
              ? labels.modalSending
              : sent
                ? labels.modalSent
                : labels.modalSendButton}
          </button>
        </div>
      </div>
    </div>
  );
}
