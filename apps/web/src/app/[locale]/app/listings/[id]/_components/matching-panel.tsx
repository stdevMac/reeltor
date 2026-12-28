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
import { CircleHalf } from "@phosphor-icons/react";
import {
  APP_BADGE,
  APP_BTN_GHOST,
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
  APP_EYEBROW,
  APP_INPUT,
} from "@/components/app-chrome";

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
  score: string;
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
  modalErrorAlreadyContacted: string;
  modalErrorUnsupportedPeer: string;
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
      <div className={`mt-5 ${APP_CARD} text-center`}>
        <CircleHalf
          size={18}
          weight="fill"
          aria-hidden="true"
          className="mx-auto text-sand-200/70"
        />
        <p className="mt-2 text-sm font-medium text-neutral-200">
          {props.labels.empty}
        </p>
        <p className="mt-2 text-xs leading-relaxed text-neutral-400">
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
    <li className={`${APP_CARD} p-4`}>
      <div className="flex items-baseline justify-between gap-3">
        <div className="min-w-0">
          <div className="truncate text-sm font-medium text-neutral-100">
            {row.buyerLabel}
          </div>
          <div className="mt-1.5 flex items-center gap-2">
            <span
              className={
                isQualified
                  ? `${APP_BADGE} border-sand-300/40 bg-sand-300/[0.08] text-sand-100`
                  : `${APP_BADGE} text-neutral-400`
              }
            >
              {isQualified ? labels.qualified : labels.soft}
            </span>
            {row.conversationId && (
              <a
                href={`/${locale}/app/inbox/${row.conversationId}`}
                className="text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
              >
                {labels.inboxCta}
              </a>
            )}
          </div>
        </div>
        <div className="text-right">
          <div className={`${APP_EYEBROW} text-neutral-400`}>
            {labels.score}
          </div>
          <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-neutral-50 leading-none">
            {row.score}
            <span className="text-xs font-normal text-neutral-400">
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
              ? `${APP_BTN_SECONDARY} min-h-9 border-sand-300/40 bg-sand-300/[0.08] px-3 py-1.5 text-xs text-sand-100 hover:border-sand-300/60 hover:bg-sand-300/[0.16]`
              : `${APP_BTN_SECONDARY} min-h-9 px-3 py-1.5 text-xs text-neutral-400`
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
        className={`${APP_CARD} w-full max-w-[480px] p-6 md:p-7`}
        onClick={(e) => e.stopPropagation()}
      >
        <h3
          id="first-touch-title"
          className="font-display text-xl font-semibold leading-tight tracking-tight text-neutral-50"
        >
          {labels.modalTitle}
        </h3>
        <p className="mt-2 text-sm leading-relaxed text-neutral-400">
          {labels.modalSubtitle.replace("{buyer}", row.buyerLabel)}
        </p>
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          rows={5}
          disabled={pending || sent}
          aria-label={labels.modalTitle}
          className={`${APP_INPUT} mt-4 resize-y p-3 leading-relaxed`}
        />
        {error && (
          <div
            role="alert"
            className="mt-3 rounded-lg border surface-error px-3 py-2 text-xs"
          >
            {error}
          </div>
        )}
        {sent && (
          <div
            role="status"
            className="mt-3 rounded-lg border surface-success px-3 py-2 text-xs"
          >
            {labels.modalSent}
          </div>
        )}
        <div className="mt-5 flex items-center justify-end gap-3">
          <button
            type="button"
            onClick={close}
            disabled={pending}
            className={APP_BTN_GHOST}
          >
            {labels.modalCancelButton}
          </button>
          <button
            type="button"
            onClick={send}
            disabled={pending || sent}
            className={APP_BTN_PRIMARY}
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
