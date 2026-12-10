'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { TurnstileField } from '@/components/turnstile-widget';
import { normalizePhoneE164 } from '@/lib/normalize-phone';
import { LISTING_EYEBROW } from '@/components/public/listing-chrome';

interface SlotDTO {
  startAt: string;
  endAt: string;
}

export interface BookingLabels {
  heading: string;
  requestedTitle: string;
  heldBody: string;
  /** Template with a {time} placeholder, substituted client-side once we know the hold time. */
  heldBodyUntil: string;
  takenWarning: string;
  noSlots: string;
  noSlotsHint?: string;
  /** Accessible group label for the slot picker (visually hidden). */
  slotsLegend: string;
  /** Accessible name for one slot button; {time} substituted per slot. */
  slotAriaLabel: string;
  nameLabel: string;
  namePlaceholder: string;
  whatsappLabel: string;
  whatsappPlaceholder: string;
  phoneHelp: string;
  phoneError: string;
  verifying: string;
  verificationHelp: string;
  /** Shown when Turnstile fails/times out; submit stays disabled until retry. */
  verificationFailed: string;
  /** Button that resets the Turnstile widget after a verification failure. */
  verificationRetry: string;
  showMoreSlots: string;
  showFewerSlots: string;
  submitting: string;
  submit: string;
  genericError: string;
  /** Shown when the API returns rate_limited without a usable retryAfter. */
  rateLimited: string;
  /** Template with a {minutes} placeholder when retryAfter seconds are known. */
  rateLimitedMinutes: string;
}

const INITIAL_SLOT_LIMIT = 12;

export function BookingForm(props: {
  listingId: string;
  locale: string;
  slots: SlotDTO[];
  timezone: string;
  market?: string | null;
  labels: BookingLabels;
  /** Cloudflare Turnstile site key, passed from the Server Component (runtime
   *  env). null/undefined → challenge disabled (dev / no-Turnstile deploy). */
  turnstileSiteKey?: string | null;
  /** Turnstile UI language matched to the page locale. */
  turnstileLang?: string;
}) {
  const { labels } = props;
  const [slots, setSlots] = useState(props.slots);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [state, setState] = useState<
    'idle' | 'submitting' | 'done' | 'taken' | 'error' | 'rate_limited'
  >('idle');
  const [heldUntil, setHeldUntil] = useState<string | null>(null);
  /** Seconds until the buyer may retry after a rate_limited response. */
  const [retryAfterSec, setRetryAfterSec] = useState<number | null>(null);
  const [showAllSlots, setShowAllSlots] = useState(false);
  // Turnstile token for the booking POST. Required only when a site key is
  // configured; the bump-on-409 nonce refreshes the single-use token before a
  // slot-taken retry (a redeemed token would otherwise fail the server verify).
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  const [turnstileNonce, setTurnstileNonce] = useState(0);
  // True when the widget failed/timed out without a token. Stops infinite
  // "Verifying…" and offers retry; submit stays gated (no silent skip).
  const [turnstileFailed, setTurnstileFailed] = useState(false);
  const confirmHeadingRef = useRef<HTMLHeadingElement>(null);
  const contactRef = useRef<HTMLDivElement>(null);
  const nameInputRef = useRef<HTMLInputElement>(null);

  // On success, move focus to the confirmation heading so screen-reader and
  // keyboard users land on the new content (the form is replaced wholesale, so
  // focus would otherwise be lost to <body>). The heading describes itself with
  // the held-time body via aria-describedby, so focusing it announces the FULL
  // confirmation exactly once — no role="status" live region, which would
  // double-announce alongside the focus move.
  useEffect(() => {
    if (state === 'done') confirmHeadingRef.current?.focus();
  }, [state]);

  const slotDateKey = (iso: string) => {
    const d = new Date(iso);
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: props.timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(d);
  };
  const fmtDate = (iso: string) =>
    new Intl.DateTimeFormat(props.locale, {
      timeZone: props.timezone,
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    }).format(new Date(iso));
  // Format slot time in the PAGE locale (not the browser/system locale —
  // `undefined` there rendered English on /es-AR and /pt-BR). Keep hour12:
  // false so "17:00" renders 24-hour regardless of locale defaults.
  const fmtTime = (iso: string) =>
    new Intl.DateTimeFormat(props.locale, {
      timeZone: props.timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  const fmt = (iso: string) => `${fmtDate(iso)}, ${fmtTime(iso)}`;
  const visibleSlots = showAllSlots ? slots : slots.slice(0, INITIAL_SLOT_LIMIT);
  const groupedSlots = visibleSlots.reduce<Array<{ key: string; label: string; slots: SlotDTO[] }>>(
    (acc, slot) => {
      const key = slotDateKey(slot.startAt);
      const group = acc.find((g) => g.key === key);
      if (group) group.slots.push(slot);
      else acc.push({ key, label: fmtDate(slot.startAt), slots: [slot] });
      return acc;
    },
    [],
  );
  const hiddenSlotCount = Math.max(0, slots.length - visibleSlots.length);

  const normalizedWhatsapp = normalizePhoneE164(whatsapp, props.market);
  const validPhone = normalizedWhatsapp !== null;
  // Block submit until Turnstile reports a token (only when configured).
  const needsToken = !!props.turnstileSiteKey && !turnstileToken;

  const handleTurnstileToken = useCallback((token: string | null) => {
    setTurnstileToken(token);
    if (token) setTurnstileFailed(false);
  }, []);

  const handleTurnstileError = useCallback(() => {
    setTurnstileToken(null);
    setTurnstileFailed(true);
  }, []);

  const retryTurnstile = useCallback(() => {
    setTurnstileFailed(false);
    setTurnstileToken(null);
    setTurnstileNonce((n) => n + 1);
  }, []);

  function pickSlot(startAt: string) {
    setPicked(startAt);
    contactRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    nameInputRef.current?.focus();
  }

  async function submit() {
    if (!picked || !validPhone || name.trim() === '' || needsToken) return;
    setState('submitting');
    setRetryAfterSec(null);
    try {
      const res = await fetch(`/api/listings/${props.listingId}/viewings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          whatsapp: normalizedWhatsapp,
          startAt: picked,
          ...(props.turnstileSiteKey ? { turnstileToken: turnstileToken ?? '' } : {}),
        }),
      });
      // The token was redeemed by this request (single-use). Whatever happens
      // next, refresh the widget so a retry carries a fresh token rather than a
      // spent one the server would reject.
      if (props.turnstileSiteKey) {
        setTurnstileToken(null);
        setTurnstileFailed(false);
        setTurnstileNonce((n) => n + 1);
      }
      if (res.status === 409) {
        const conflict = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (
          conflict.error === 'buyer_holds_full' ||
          conflict.error === 'contact_assigned_to_another_agent'
        ) {
          setState('error');
          return;
        }
        // Guard the slot-refetch JSON parse — a rejected fetch or non-JSON body
        // must still land on a usable 'taken' state, not leave us stuck.
        const fresh = await fetch(`/api/listings/${props.listingId}/slots`)
          .then((r) => r.json())
          .catch(() => ({}));
        setSlots(fresh.slots ?? []);
        setPicked(null);
        setState('taken');
        return;
      }
      if (!res.ok) {
        // Parse the error body when possible so rate_limited can show a wait
        // message instead of the generic failure copy.
        const errBody = (await res.json().catch(() => ({}))) as {
          error?: string;
          retryAfter?: number;
        };
        if (errBody.error === 'rate_limited') {
          const retry =
            typeof errBody.retryAfter === 'number' &&
            Number.isFinite(errBody.retryAfter) &&
            errBody.retryAfter > 0
              ? errBody.retryAfter
              : null;
          setRetryAfterSec(retry);
          setState('rate_limited');
          return;
        }
        setState('error');
        return;
      }
      const body = await res.json().catch(() => ({}));
      setHeldUntil(body.heldUntilIso ?? null);
      setState('done');
    } catch {
      // Network failure / aborted fetch — surface the generic error rather than
      // leaving the button stuck on the 'submitting' label forever.
      setState('error');
    }
  }

  const rateLimitedMessage =
    retryAfterSec != null
      ? labels.rateLimitedMinutes.replace(
          '{minutes}',
          String(Math.max(1, Math.ceil(retryAfterSec / 60))),
        )
      : labels.rateLimited;

  if (state === 'done') {
    return (
      <div
        data-cookie-consent-avoid-bottom="true"
        className="min-h-screen bg-canvas px-5 pb-56 pt-10 text-neutral-100"
      >
        <div className="mx-auto max-w-md space-y-3 rounded-2xl border border-white/[0.08] bg-surface p-6">
          <h1
            ref={confirmHeadingRef}
            tabIndex={-1}
            aria-describedby="booking-confirm-body"
            className="font-display text-xl font-semibold text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
          >
            {labels.requestedTitle}
          </h1>
          <p id="booking-confirm-body" className="text-sm leading-relaxed text-neutral-300 sm:text-base">
            {heldUntil
              ? labels.heldBodyUntil.replace('{time}', fmt(heldUntil))
              : labels.heldBody}
          </p>
        </div>
      </div>
    );
  }

  return (
    <div
      data-cookie-consent-avoid-bottom="true"
      className="min-h-screen bg-canvas px-5 pb-56 pt-10 text-neutral-100"
    >
      <div className="mx-auto max-w-md space-y-6">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-50">
          {labels.heading}
        </h1>

        {state === 'taken' && (
          <p className="rounded-xl border surface-warning px-4 py-3 text-sm">
            {labels.takenWarning}
          </p>
        )}

        {/* Slot grid — a labelled group of toggle buttons so assistive tech
            announces both the purpose and which time is selected (border colour
            alone conveyed neither). */}
        {slots.length === 0 ? (
          <div className="space-y-2 rounded-2xl border border-white/[0.08] bg-surface p-5">
            <p className="text-sm font-medium text-neutral-200">{labels.noSlots}</p>
            {labels.noSlotsHint && (
              <p className="text-sm leading-relaxed text-neutral-400">
                {labels.noSlotsHint}
              </p>
            )}
          </div>
        ) : (
          <div role="group" aria-label={labels.slotsLegend} className="space-y-4">
            {groupedSlots.map((group) => (
              <div key={group.key} className="space-y-2">
                <div className={LISTING_EYEBROW}>
                  {group.label}
                </div>
                <div className="grid grid-cols-2 gap-2">
                  {group.slots.map((s) => (
                    <button
                      key={s.startAt}
                      type="button"
                      aria-pressed={picked === s.startAt}
                      aria-label={labels.slotAriaLabel.replace('{time}', fmt(s.startAt))}
                      onClick={() => pickSlot(s.startAt)}
                      className={
                        picked === s.startAt
                          ? 'inline-flex min-h-11 items-center justify-center rounded-xl border-2 border-sand-200 bg-surface-hover px-3 py-2.5 font-mono text-sm font-semibold tabular-nums text-sand-200 transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50'
                          : 'inline-flex min-h-11 items-center justify-center rounded-xl border border-white/[0.08] bg-surface-elevated px-3 py-2.5 font-mono text-sm tabular-nums text-neutral-200 transition-colors duration-150 ease-out hover:border-white/[0.18] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50'
                      }
                    >
                      {fmtTime(s.startAt)}
                    </button>
                  ))}
                </div>
              </div>
            ))}
            {slots.length > INITIAL_SLOT_LIMIT && (
              <button
                type="button"
                onClick={() => setShowAllSlots((v) => !v)}
                className="min-h-11 w-full rounded-xl border border-white/[0.08] bg-surface px-4 py-2.5 text-sm font-medium text-neutral-200 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {showAllSlots
                  ? labels.showFewerSlots
                  : hiddenSlotCount > 0
                    ? labels.showMoreSlots
                    : labels.showFewerSlots}
              </button>
            )}
          </div>
        )}

        {slots.length > 0 && (
        <div ref={contactRef} className="space-y-4 scroll-mt-6">
          {/* Name */}
          <div className="grid gap-1.5">
            <label htmlFor="booking-name" className="text-xs font-medium text-neutral-300">
              {labels.nameLabel}
            </label>
            <input
              id="booking-name"
              ref={nameInputRef}
              name="name"
              placeholder={labels.namePlaceholder}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="min-h-11 w-full rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            />
          </div>

          {/* WhatsApp */}
          <div className="grid gap-1.5">
            <label htmlFor="booking-whatsapp" className="text-xs font-medium text-neutral-300">
              {labels.whatsappLabel}
            </label>
            <input
              id="booking-whatsapp"
              name="whatsapp"
              type="tel"
              inputMode="tel"
              aria-invalid={!validPhone && whatsapp.length > 0}
              aria-describedby={
                !validPhone && whatsapp.length > 0
                  ? 'booking-whatsapp-error'
                  : 'booking-whatsapp-help'
              }
              placeholder={labels.whatsappPlaceholder}
              value={whatsapp}
              onChange={(e) => setWhatsapp(e.target.value)}
              className="min-h-11 w-full rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
            />
            {!validPhone && whatsapp.length > 0 && (
              <p id="booking-whatsapp-error" className="text-xs text-rose-300">
                {labels.phoneError}
              </p>
            )}
            {(validPhone || whatsapp.length === 0) && (
              <span id="booking-whatsapp-help" className="text-xs leading-snug text-neutral-400">
                {labels.phoneHelp}
              </span>
            )}
          </div>
        </div>
        )}

        {/* Turnstile — invisible/managed challenge that produces the token the
            booking POST is gated on. Renders only when a site key is configured
            (dev / no-Turnstile deploys skip it). resetNonce refreshes the
            single-use token before a slot-taken retry. */}
        {slots.length > 0 && props.turnstileSiteKey && (
          <div className="space-y-2">
            {needsToken && !turnstileFailed && (
              <div className="space-y-1">
                <p className="text-xs leading-relaxed text-neutral-400" role="status">
                  {labels.verifying}
                </p>
                <p className="text-xs leading-relaxed text-neutral-400">
                  {labels.verificationHelp}
                </p>
              </div>
            )}
            {turnstileFailed && (
              <div className="space-y-1.5" role="alert">
                <p className="text-xs leading-relaxed text-rose-300">
                  {labels.verificationFailed}
                </p>
                <button
                  type="button"
                  onClick={retryTurnstile}
                  className="text-xs font-medium text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                >
                  {labels.verificationRetry}
                </button>
              </div>
            )}
            <TurnstileField
              siteKey={props.turnstileSiteKey}
              language={props.turnstileLang}
              onToken={handleTurnstileToken}
              onError={handleTurnstileError}
              resetNonce={turnstileNonce}
            />
          </div>
        )}

        {slots.length > 0 && (
        <button
          disabled={!picked || !validPhone || name.trim() === '' || state === 'submitting' || needsToken}
          onClick={submit}
          className="min-h-11 w-full rounded-full bg-sand-200 px-4 py-3 text-base font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:bg-surface-elevated disabled:text-neutral-400"
        >
          {state === 'submitting' ? labels.submitting : labels.submit}
        </button>
        )}

        {state === 'error' && (
          <p role="alert" className="text-sm text-rose-300">{labels.genericError}</p>
        )}
        {state === 'rate_limited' && (
          <p role="alert" className="text-sm text-rose-300">
            {rateLimitedMessage}
          </p>
        )}
      </div>
    </div>
  );
}
