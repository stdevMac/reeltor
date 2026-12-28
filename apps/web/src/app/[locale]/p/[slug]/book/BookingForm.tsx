'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { AltchaField } from '@/components/altcha-widget';
import { useInstanceConfig } from '@/components/instance-provider';
import { TurnstileField } from '@/components/turnstile-widget';
import {
  buildGoogleCalendarUrl,
  buildIcsContent,
  buildIcsDataUri,
} from '@/lib/calendar-links';
import { normalizePhoneE164 } from '@/lib/normalize-phone';
import { tzLabel } from '@/lib/tz-label';
import { LISTING_EYEBROW } from '@/components/public/listing-chrome';

interface SlotDTO {
  startAt: string;
  endAt: string;
}

export interface BookingPropertySummary {
  title: string;
  priceText?: string | null;
  operationLabel?: string | null;
}

export interface BookingLabels {
  heading: string;
  requestedTitle: string;
  heldBody: string;
  /** Template with a {time} placeholder, substituted client-side once we know the hold time. */
  heldBodyUntil: string;
  heldBodyNeutral?: string;
  heldBodyUntilNeutral?: string;
  takenWarning: string;
  noSlots: string;
  noSlotsHint?: string;
  requestTimeTitle?: string;
  requestTimeHint?: string;
  preferredTimeLabel?: string;
  preferredTimePlaceholder?: string;
  requestTimeSubmit?: string;
  requestTimeSuccessTitle?: string;
  requestTimeSuccessBody?: string;
  whatsappCta?: string;
  backToListing?: string;
  confirmedSlotLabel?: string;
  addToGoogleCalendar?: string;
  downloadIcs?: string;
  viewingEventTitle?: string;
  manageViewingLink?: string;
  /** Accessible group label for the slot picker (visually hidden). */
  slotsLegend: string;
  /** Accessible name for one slot button; {time} substituted per slot. */
  slotAriaLabel: string;
  nameLabel: string;
  namePlaceholder: string;
  whatsappLabel: string;
  whatsappPlaceholder: string;
  phoneLabel?: string;
  phonePlaceholder?: string;
  phoneHelp: string;
  phoneError: string;
  verifying: string;
  verificationHelp: string;
  /** Shown when CAPTCHA fails/times out; submit stays disabled until retry. */
  verificationFailed: string;
  /** Button that resets the CAPTCHA widget after a verification failure. */
  verificationRetry: string;
  showMoreSlots: string;
  showFewerSlots: string;
  submitting: string;
  submit: string;
  genericError: string;
  errorTooManyHolds?: string;
  errorAgentHoldsFull?: string;
  /** Shown when the API returns rate_limited without a usable retryAfter. */
  rateLimited: string;
  /** Template with a {minutes} placeholder when retryAfter seconds are known. */
  rateLimitedMinutes: string;
}

interface ConfirmedBooking {
  startAtIso: string;
  endAtIso: string;
  viewingId: string | null;
  buyerToken: string | null;
}

const INITIAL_SLOT_LIMIT = 12;

export function BookingForm(props: {
  listingId: string;
  locale: string;
  slots: SlotDTO[];
  timezone: string;
  market?: string | null;
  labels: BookingLabels;
  captchaProvider?: 'none' | 'altcha' | 'turnstile';
  /** Cloudflare Turnstile site key, passed from the Server Component (runtime
   *  env). null/undefined → challenge disabled (dev / no-Turnstile deploy). */
  turnstileSiteKey?: string | null;
  /** Turnstile UI language matched to the page locale. */
  turnstileLang?: string;
  /** Business WhatsApp deep-link URL when agent WhatsApp is connected. */
  waUrl?: string | null;
  /** Link back to the listing detail page. */
  backToListingHref?: string | null;
  /** Property summary shown in confirmation screen. */
  propertySummary?: BookingPropertySummary | null;
}) {
  const { labels } = props;
  const instanceConfig = useInstanceConfig();
  const [slots, setSlots] = useState(props.slots);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState('');
  const [whatsapp, setWhatsapp] = useState('');
  const [preferredTime, setPreferredTime] = useState('');
  const [hp, setHp] = useState('');
  const [state, setState] = useState<
    'idle' | 'submitting' | 'done' | 'requested' | 'taken' | 'error' | 'rate_limited'
  >('idle');
  const [heldUntil, setHeldUntil] = useState<string | null>(null);
  /** This number asked the agent for no more messages. */
  const [noMessages, setNoMessages] = useState(false);
  const [confirmedBooking, setConfirmedBooking] =
    useState<ConfirmedBooking | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  /** Seconds until the buyer may retry after a rate_limited response. */
  const [retryAfterSec, setRetryAfterSec] = useState<number | null>(null);
  const [showAllSlots, setShowAllSlots] = useState(false);
  // CAPTCHA token (ALTCHA or Turnstile). Required only when configured; the
  // bump-on-409 nonce refreshes the single-use token before a slot-taken retry.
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
  // focus would otherwise be lost to <body>).
  useEffect(() => {
    if (state === 'done' || state === 'requested') {
      confirmHeadingRef.current?.focus();
    }
  }, [state]);

  const effectiveCaptchaProvider =
    props.captchaProvider && props.captchaProvider !== 'none'
      ? props.captchaProvider
      : instanceConfig.captcha.provider !== 'none'
        ? instanceConfig.captcha.provider
        : props.turnstileSiteKey
          ? 'turnstile'
          : 'none';
  const effectiveTurnstileKey =
    effectiveCaptchaProvider === 'turnstile'
      ? (props.turnstileSiteKey ?? instanceConfig.captcha.siteKey ?? null)
      : null;
  const captchaRequired =
    effectiveCaptchaProvider === 'altcha' ||
    (effectiveCaptchaProvider === 'turnstile' && Boolean(effectiveTurnstileKey));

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
  // Format slot time in the PAGE locale (not the browser/system locale).
  // Keep hour12: false so "17:00" renders 24-hour regardless of locale defaults.
  const fmtTime = (iso: string) =>
    new Intl.DateTimeFormat(props.locale, {
      timeZone: props.timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date(iso));
  const fmt = (iso: string) => `${fmtDate(iso)}, ${fmtTime(iso)}`;
  const visibleSlots = showAllSlots ? slots : slots.slice(0, INITIAL_SLOT_LIMIT);
  const groupedSlots = visibleSlots.reduce<
    Array<{ key: string; label: string; slots: SlotDTO[] }>
  >((acc, slot) => {
    const key = slotDateKey(slot.startAt);
    const group = acc.find((g) => g.key === key);
    if (group) group.slots.push(slot);
    else acc.push({ key, label: fmtDate(slot.startAt), slots: [slot] });
    return acc;
  }, []);
  const hiddenSlotCount = Math.max(0, slots.length - visibleSlots.length);

  const normalizedWhatsapp = normalizePhoneE164(whatsapp, props.market);
  const validPhone = normalizedWhatsapp !== null;
  // Block submit until CAPTCHA reports a token (only when configured).
  const needsToken = captchaRequired && !turnstileToken;

  const hasWhatsApp = Boolean(props.waUrl);
  const effectivePhoneLabel = hasWhatsApp
    ? labels.whatsappLabel
    : (labels.phoneLabel ?? labels.whatsappLabel);
  const effectivePhonePlaceholder = hasWhatsApp
    ? labels.whatsappPlaceholder
    : (labels.phonePlaceholder ?? labels.whatsappPlaceholder);
  const confirmsOnWhatsApp = hasWhatsApp && !noMessages;
  const effectiveHeldBody = confirmsOnWhatsApp
    ? labels.heldBody
    : (labels.heldBodyNeutral ?? labels.heldBody);
  const effectiveHeldBodyUntil = confirmsOnWhatsApp
    ? labels.heldBodyUntil
    : (labels.heldBodyUntilNeutral ?? labels.heldBodyUntil);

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

  function mapErrorCopy(code?: string): string {
    if (code === 'buyer_holds_full' || code === 'too_many_holds') {
      return labels.errorTooManyHolds ?? labels.genericError;
    }
    if (code === 'agent_holds_full') {
      return labels.errorAgentHoldsFull ?? labels.genericError;
    }
    return labels.genericError;
  }

  function resetCaptchaAfterAttempt() {
    if (captchaRequired) {
      setTurnstileToken(null);
      setTurnstileFailed(false);
      setTurnstileNonce((n) => n + 1);
    }
  }

  async function submit() {
    if (!picked || !validPhone || name.trim() === '' || needsToken) return;
    setState('submitting');
    setErrorMessage(null);
    setRetryAfterSec(null);
    const pickedSlot = slots.find((s) => s.startAt === picked) ?? null;
    try {
      const res = await fetch(`/api/listings/${props.listingId}/viewings`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          name,
          whatsapp: normalizedWhatsapp,
          startAt: picked,
          locale: props.locale,
          ...(captchaRequired ? { captchaToken: turnstileToken ?? '' } : {}),
        }),
      });
      resetCaptchaAfterAttempt();

      if (res.status === 409) {
        const conflict = (await res.json().catch(() => ({}))) as {
          error?: string;
        };
        if (conflict.error === 'buyer_holds_full') {
          setErrorMessage(mapErrorCopy(conflict.error));
          setState('error');
          return;
        }
        const fresh = await fetch(`/api/listings/${props.listingId}/slots`)
          .then((r) => (r.ok ? r.json() : null))
          .catch(() => null);
        // A failed refresh is not "no times left": keep the other known slots.
        setSlots((prev) =>
          Array.isArray(fresh?.slots)
            ? fresh.slots
            : prev.filter((s) => s.startAt !== picked),
        );
        setPicked(null);
        setState('taken');
        return;
      }

      if (!res.ok) {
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
        setErrorMessage(mapErrorCopy(errBody.error));
        setState('error');
        return;
      }

      const body = (await res.json().catch(() => ({}))) as {
        heldUntilIso?: string;
        noMessages?: boolean;
        startAtIso?: string;
        endAtIso?: string;
        viewingId?: string;
        buyerToken?: string;
      };
      const startAtIso = body.startAtIso ?? picked;
      const endAtIso =
        body.endAtIso ??
        pickedSlot?.endAt ??
        new Date(new Date(startAtIso).getTime() + 30 * 60_000).toISOString();
      setHeldUntil(body.heldUntilIso ?? null);
      setNoMessages(body.noMessages === true);
      setConfirmedBooking({
        startAtIso,
        endAtIso,
        viewingId: body.viewingId ?? null,
        buyerToken: body.buyerToken ?? null,
      });
      setState('done');
    } catch {
      setErrorMessage(labels.genericError);
      setState('error');
    }
  }

  async function submitTimeRequest(e: React.FormEvent) {
    e.preventDefault();
    if (
      !validPhone ||
      name.trim() === '' ||
      preferredTime.trim().length < 2 ||
      needsToken
    ) {
      return;
    }
    setState('submitting');
    setErrorMessage(null);
    setRetryAfterSec(null);
    try {
      const res = await fetch(
        `/api/listings/${props.listingId}/viewing-request`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            name: name.trim(),
            phone: normalizedWhatsapp,
            preferredTime: preferredTime.trim(),
            hp,
            locale: props.locale,
            ...(captchaRequired ? { captchaToken: turnstileToken ?? '' } : {}),
          }),
        },
      );
      resetCaptchaAfterAttempt();

      if (!res.ok) {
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
        setErrorMessage(mapErrorCopy(errBody.error));
        setState('error');
        return;
      }

      setState('requested');
    } catch {
      setErrorMessage(labels.genericError);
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
    const eventTitle = props.propertySummary?.title
      ? `${labels.viewingEventTitle ?? 'Property viewing'}: ${props.propertySummary.title}`
      : (labels.viewingEventTitle ?? 'Property viewing');
    const calendarInput = confirmedBooking
      ? {
          title: eventTitle,
          startAtIso: confirmedBooking.startAtIso,
          endAtIso: confirmedBooking.endAtIso,
          details: heldUntil
            ? effectiveHeldBodyUntil.replace('{time}', fmt(heldUntil))
            : effectiveHeldBody,
          uid: confirmedBooking.viewingId
            ? `viewing-${confirmedBooking.viewingId}@calendar`
            : null,
        }
      : null;
    const googleCalendarHref = calendarInput
      ? buildGoogleCalendarUrl(calendarInput)
      : null;
    const icsDataUri = calendarInput
      ? buildIcsDataUri(buildIcsContent(calendarInput))
      : null;

    return (
      <div
        data-cookie-consent-avoid-bottom="true"
        className="min-h-screen bg-canvas px-5 pb-56 pt-10 text-neutral-100"
      >
        <div className="mx-auto max-w-md space-y-5 rounded-2xl border border-white/[0.08] bg-surface p-6">
          <div className="space-y-2">
            <h1
              ref={confirmHeadingRef}
              tabIndex={-1}
              aria-describedby="booking-confirm-body"
              className="font-display text-xl font-semibold text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              {labels.requestedTitle}
            </h1>
            <p
              id="booking-confirm-body"
              className="text-sm leading-relaxed text-neutral-300 sm:text-base"
            >
              {heldUntil
                ? effectiveHeldBodyUntil.replace('{time}', fmt(heldUntil))
                : effectiveHeldBody}
            </p>
          </div>

          {confirmedBooking && (
            <div className="rounded-xl border border-white/[0.08] bg-surface-elevated p-4 space-y-2">
              <div className={LISTING_EYEBROW}>
                {labels.confirmedSlotLabel ?? 'Selected time'}
              </div>
              <p className="font-mono text-sm font-semibold tabular-nums text-sand-200">
                {fmt(confirmedBooking.startAtIso)}
              </p>
              <p className="text-xs text-neutral-400">
                {tzLabel(props.timezone, new Date(confirmedBooking.startAtIso))}
              </p>
              {props.propertySummary && (
                <div className="border-t border-white/[0.06] pt-2 text-xs text-neutral-300">
                  <p className="font-medium text-neutral-100">
                    {props.propertySummary.title}
                  </p>
                  {(props.propertySummary.operationLabel ||
                    props.propertySummary.priceText) && (
                    <p className="mt-0.5 text-neutral-400">
                      {[
                        props.propertySummary.operationLabel,
                        props.propertySummary.priceText,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </p>
                  )}
                </div>
              )}
            </div>
          )}

          {(googleCalendarHref || icsDataUri) && (
            <div className="flex flex-wrap gap-2">
              {googleCalendarHref && (
                <a
                  href={googleCalendarHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-11 flex-1 items-center justify-center rounded-xl border border-white/[0.12] bg-surface-elevated px-3.5 py-2.5 text-xs font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  {labels.addToGoogleCalendar ?? 'Add to Google Calendar'}
                </a>
              )}
              {icsDataUri && (
                <a
                  href={icsDataUri}
                  download="viewing.ics"
                  className="inline-flex min-h-11 items-center justify-center rounded-xl border border-white/[0.12] bg-surface-elevated px-3.5 py-2.5 text-xs font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.22] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
                >
                  {labels.downloadIcs ?? 'Download .ics'}
                </a>
              )}
            </div>
          )}

          <div className="space-y-2 pt-1">
            {props.waUrl && (
              <a
                href={props.waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-sand-200 px-4 py-3 text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {labels.whatsappCta ?? 'Message on WhatsApp'}
              </a>
            )}
            {confirmedBooking?.buyerToken && (
              <Link
                href={`/${props.locale}/vi/${confirmedBooking.buyerToken}`}
                className="inline-flex min-h-11 w-full items-center justify-center rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-2.5 text-sm font-medium text-neutral-200 transition-colors duration-150 ease-out hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {labels.manageViewingLink ?? 'Manage or cancel viewing'}
              </Link>
            )}
            {props.backToListingHref && (
              <Link
                href={props.backToListingHref}
                className="inline-flex min-h-11 w-full items-center justify-center text-sm font-medium text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {labels.backToListing ?? 'Back to listing'}
              </Link>
            )}
          </div>
        </div>
      </div>
    );
  }

  if (state === 'requested') {
    const bodyText = (
      labels.requestTimeSuccessBody ??
      'We shared your preferred time ({time}) with the agent. They will confirm shortly.'
    ).replace('{time}', preferredTime.trim());

    return (
      <div
        data-cookie-consent-avoid-bottom="true"
        className="min-h-screen bg-canvas px-5 pb-56 pt-10 text-neutral-100"
      >
        <div className="mx-auto max-w-md space-y-5 rounded-2xl border border-white/[0.08] bg-surface p-6">
          <div className="space-y-2">
            <h1
              ref={confirmHeadingRef}
              tabIndex={-1}
              aria-describedby="booking-request-confirm-body"
              className="font-display text-xl font-semibold text-neutral-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
            >
              {labels.requestTimeSuccessTitle ?? 'Request sent'}
            </h1>
            <p
              id="booking-request-confirm-body"
              className="text-sm leading-relaxed text-neutral-300 sm:text-base"
            >
              {bodyText}
            </p>
          </div>

          <div className="space-y-2 pt-1">
            {props.waUrl && (
              <a
                href={props.waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 w-full items-center justify-center rounded-full bg-sand-200 px-4 py-3 text-sm font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {labels.whatsappCta ?? 'Message on WhatsApp'}
              </a>
            )}
            {props.backToListingHref && (
              <Link
                href={props.backToListingHref}
                className="inline-flex min-h-11 w-full items-center justify-center text-sm font-medium text-sand-200 underline-offset-4 transition-colors duration-150 ease-out hover:text-sand-100 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {labels.backToListing ?? 'Back to listing'}
              </Link>
            )}
          </div>
        </div>
      </div>
    );
  }

  const captchaBlock = captchaRequired ? (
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
      {effectiveCaptchaProvider === 'altcha' ? (
        <AltchaField
          locale={props.locale}
          onToken={handleTurnstileToken}
          onError={handleTurnstileError}
          resetNonce={turnstileNonce}
        />
      ) : effectiveTurnstileKey ? (
        <TurnstileField
          siteKey={effectiveTurnstileKey}
          language={props.turnstileLang}
          onToken={handleTurnstileToken}
          onError={handleTurnstileError}
          resetNonce={turnstileNonce}
        />
      ) : null}
    </div>
  ) : null;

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

        {slots.length === 0 ? (
          <form
            method="post"
            onSubmit={submitTimeRequest}
            className="space-y-4 rounded-2xl border border-white/[0.08] bg-surface p-5"
          >
            <div className="space-y-1">
              <h2 className="font-display text-base font-semibold text-neutral-100">
                {labels.requestTimeTitle ?? 'Request a viewing time'}
              </h2>
              <p className="text-xs leading-relaxed text-neutral-400">
                {labels.requestTimeHint ?? labels.noSlotsHint ?? labels.noSlots}
              </p>
            </div>

            <div className="grid gap-1.5">
              <label
                htmlFor="booking-request-name"
                className="text-xs font-medium text-neutral-300"
              >
                {labels.nameLabel}
              </label>
              <input
                id="booking-request-name"
                name="name"
                placeholder={labels.namePlaceholder}
                value={name}
                onChange={(e) => setName(e.target.value)}
                maxLength={120}
                className="min-h-11 w-full rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              />
            </div>

            <div className="grid gap-1.5">
              <label
                htmlFor="booking-request-phone"
                className="text-xs font-medium text-neutral-300"
              >
                {effectivePhoneLabel}
              </label>
              <input
                id="booking-request-phone"
                name="phone"
                type="tel"
                inputMode="tel"
                aria-invalid={!validPhone && whatsapp.length > 0}
                aria-describedby={
                  !validPhone && whatsapp.length > 0
                    ? 'booking-request-phone-error'
                    : 'booking-request-phone-help'
                }
                placeholder={effectivePhonePlaceholder}
                value={whatsapp}
                onChange={(e) => setWhatsapp(e.target.value)}
                className="min-h-11 w-full rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              />
              {!validPhone && whatsapp.length > 0 && (
                <p id="booking-request-phone-error" className="text-xs text-rose-300">
                  {labels.phoneError}
                </p>
              )}
              {(validPhone || whatsapp.length === 0) && (
                <span
                  id="booking-request-phone-help"
                  className="text-xs leading-snug text-neutral-400"
                >
                  {labels.phoneHelp}
                </span>
              )}
            </div>

            <div className="grid gap-1.5">
              <label
                htmlFor="booking-preferred-time"
                className="text-xs font-medium text-neutral-300"
              >
                {labels.preferredTimeLabel ?? 'Preferred day & time'}
              </label>
              <input
                id="booking-preferred-time"
                name="preferredTime"
                placeholder={
                  labels.preferredTimePlaceholder ??
                  'e.g. Tomorrow afternoon or Saturday morning'
                }
                value={preferredTime}
                onChange={(e) => setPreferredTime(e.target.value)}
                maxLength={240}
                className="min-h-11 w-full rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
              />
            </div>

            <input
              type="text"
              name="website"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              value={hp}
              onChange={(e) => setHp(e.target.value)}
              style={{
                position: 'absolute',
                left: '-9999px',
                width: 1,
                height: 1,
                opacity: 0,
              }}
            />

            {captchaBlock}

            <button
              type="submit"
              disabled={
                !validPhone ||
                name.trim() === '' ||
                preferredTime.trim().length < 2 ||
                state === 'submitting' ||
                needsToken
              }
              className="min-h-11 w-full rounded-full bg-sand-200 px-4 py-3 text-base font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:bg-surface-elevated disabled:text-neutral-400"
            >
              {state === 'submitting'
                ? labels.submitting
                : (labels.requestTimeSubmit ?? 'Send viewing request')}
            </button>

            {props.waUrl && (
              <a
                href={props.waUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex min-h-11 w-full items-center justify-center rounded-full border border-white/[0.14] bg-surface-elevated px-4 py-3 text-sm font-medium text-neutral-100 transition-colors duration-150 ease-out hover:border-white/[0.24] hover:bg-surface-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50"
              >
                {labels.whatsappCta ?? 'Message on WhatsApp'}
              </a>
            )}
          </form>
        ) : (
          <div role="group" aria-label={labels.slotsLegend} className="space-y-4">
            <p className="text-xs text-neutral-400">
              {tzLabel(props.timezone, new Date(slots[0]!.startAt))}
            </p>
            {groupedSlots.map((group) => (
              <div key={group.key} className="space-y-2">
                <div className={LISTING_EYEBROW}>{group.label}</div>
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
          <form
        method="post"
            className="space-y-6"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <div ref={contactRef} className="space-y-4 scroll-mt-6">
              {/* Name */}
              <div className="grid gap-1.5">
                <label
                  htmlFor="booking-name"
                  className="text-xs font-medium text-neutral-300"
                >
                  {labels.nameLabel}
                </label>
                <input
                  id="booking-name"
                  ref={nameInputRef}
                  name="name"
                  placeholder={labels.namePlaceholder}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  maxLength={120}
                  className="min-h-11 w-full rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 text-sm text-neutral-100 placeholder:text-neutral-500 transition-colors duration-150 ease-out focus:border-sand-300/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas"
                />
              </div>

              {/* Phone / WhatsApp */}
              <div className="grid gap-1.5">
                <label
                  htmlFor="booking-whatsapp"
                  className="text-xs font-medium text-neutral-300"
                >
                  {effectivePhoneLabel}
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
                  placeholder={effectivePhonePlaceholder}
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
                  <span
                    id="booking-whatsapp-help"
                    className="text-xs leading-snug text-neutral-400"
                  >
                    {labels.phoneHelp}
                  </span>
                )}
              </div>
            </div>

            {captchaBlock}

            <button
              type="submit"
              disabled={
                !picked ||
                !validPhone ||
                name.trim() === '' ||
                state === 'submitting' ||
                needsToken
              }
              className="min-h-11 w-full rounded-full bg-sand-200 px-4 py-3 text-base font-semibold text-neutral-950 transition-colors duration-150 ease-out hover:bg-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/50 focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:cursor-not-allowed disabled:bg-surface-elevated disabled:text-neutral-400"
            >
              {state === 'submitting' ? labels.submitting : labels.submit}
            </button>
          </form>
        )}

        {state === 'error' && (
          <p role="alert" className="text-sm text-rose-300">
            {errorMessage ?? labels.genericError}
          </p>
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
