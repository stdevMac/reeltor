'use client';

import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion, useReducedMotion } from 'framer-motion';
import { APP_BTN_GHOST, APP_BTN_PRIMARY, APP_INPUT } from '@/components/app-chrome';
import type {
  InterviewErrorCode,
  InterviewInput,
  InterviewResult,
} from '@/app/[locale]/app/onboarding/interview/_actions';
import {
  interviewErrorMessage,
  interviewErrorStep,
} from '@/app/[locale]/app/onboarding/interview/_error-message';
import {
  interviewListingUrlSchema,
  normalizeInterviewListingUrl,
} from '@/app/[locale]/app/onboarding/interview/_listing-url';
import { guessMarket } from '@/lib/market-inference';
import { normalizePhoneE164 } from '@/lib/normalize-phone';
import { MARKET_CODES, type MarketCode } from '@reeltor/listings/markets';
import {
  INTERVIEW_STEPS as STEPS,
  nextStep,
  prevStep,
  type InterviewStep as Step,
} from './interview-steps';

type Labels = Record<string, string>;
type Focus = 'buyer_side' | 'listing_side' | 'both';

interface InterviewInitial {
  displayName: string;
  focus: Focus | null;
  specialty: string | null;
  city: string | null;
  languages: string[];
  personalWhatsappE164: string | null;
  aiName?: string | null;
  market?: MarketCode | null;
  /** The stored onboardingListingUrl. Absent from the prefill it would be
   *  silently nulled on every rerun, taking the welcome auto-import card with
   *  it. Only the explicit Skip button is allowed to clear it. */
  listingUrl?: string | null;
}

interface InterviewDraft {
  step: Step;
  name: string;
  focus: Focus | null;
  specialty: string;
  city: string;
  languages: string[];
  personalWhatsappE164: string;
  listingUrl: string;
  aiName: string;
  /** Set once the agent chose one; until then it follows the city. */
  market: MarketCode | null;
}

// Versioned so a future shape change can abandon stale drafts safely.
//
// v2: the MEANING of listingUrl changed. v1 seeded it from '' rather than from
// the profile, so an empty value in a v1 draft says nothing about intent; v2
// seeds it from onboardingListingUrl, where empty means the agent cleared it.
// Restoring a v1 draft under v2 rules silently nulls a stored listing URL — the
// exact implicit wipe the prefill was added to remove. Abandoning those drafts
// costs at most one unfinished interview per agent, once.
function draftKey(userId: string): string {
  return `reeltor.interview.v2.${userId}`;
}

interface Props {
  locale: string;
  userId: string;
  /** Prefill for reruns from Settings; null for first-timers. */
  initial: InterviewInitial | null;
  labels: Labels;
  marketLabels: Record<MarketCode, string>;
  sampleVideoUrl: string | null;
  paid: boolean;
  /** Whether WhatsApp transport is enabled; false allows skipping the phone step. */
  whatsappEnabled?: boolean;
  /** Read-only team member. Orthogonal to `paid`: access is inherited from the
   *  owner's plan, so a viewer is `paid` and still refused on every write. */
  viewer: boolean;
  /** Paid Team checkout path — wow CTA returns to welcome?intent=team (#77). */
  teamIntent?: boolean;
  billingHref: string;
  listingsNewHref: string;
  companyListingsHref: string;
  /** Used when `teamIntent` so post-interview lands on #77 Team primary CTA. */
  welcomeTeamHref?: string;
  action: (input: InterviewInput) => Promise<InterviewResult>;
}

const stepVariants = {
  enter: { opacity: 0, y: 14 },
  center: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: -10 },
};

function defaultLang(locale: string): string {
  if (locale.startsWith('es')) return 'es-AR';
  if (locale.startsWith('pt')) return 'pt-BR';
  return 'en';
}

const LANG_OPTIONS = ['es-AR', 'pt-BR', 'en'];
const LANG_NAME: Record<string, string> = { 'es-AR': 'Español', 'pt-BR': 'Português', en: 'English' };

export function InterviewChat({
  locale,
  userId,
  initial,
  labels,
  marketLabels,
  sampleVideoUrl,
  paid,
  whatsappEnabled = true,
  viewer,
  teamIntent = false,
  billingHref,
  listingsNewHref,
  companyListingsHref,
  welcomeTeamHref,
  action,
}: Props) {
  const reducedMotion = useReducedMotion();
  const [step, setStep] = useState<Step>('name');
  const [name, setName] = useState(initial?.displayName ?? '');
  const [aiName, setAiName] = useState(initial?.aiName ?? '');
  const [focus, setFocus] = useState<Focus | null>(initial?.focus ?? null);
  const [specialty, setSpecialty] = useState(initial?.specialty ?? '');
  const [city, setCity] = useState(initial?.city ?? '');
  const [languages, setLanguages] = useState<string[]>(() => {
    const fromProfile = (initial?.languages ?? []).filter((l) => LANG_OPTIONS.includes(l));
    return fromProfile.length > 0 ? fromProfile : [defaultLang(locale)];
  });
  const [personalWhatsappE164, setPersonalWhatsappE164] = useState(
    initial?.personalWhatsappE164 ?? '',
  );
  const [listingUrl, setListingUrl] = useState(initial?.listingUrl ?? '');
  const [chosenMarket, setChosenMarket] = useState<MarketCode | null>(initial?.market ?? null);
  const [timeZone, setTimeZone] = useState('');
  useEffect(() => setTimeZone(Intl.DateTimeFormat().resolvedOptions().timeZone), []);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<InterviewErrorCode | null>(null);
  const [importedId, setImportedId] = useState<string | null>(null);

  // A2: restore an in-progress draft (per user). Runs once on mount; the
  // profile prefill above is the base, a saved draft wins on top of it.
  const hydrated = useRef(false);
  useEffect(() => {
    try {
      const raw = window.localStorage.getItem(draftKey(userId));
      if (!raw) return;
      const draft = JSON.parse(raw) as Partial<InterviewDraft>;
      if (typeof draft.name === 'string') setName(draft.name);
      if (typeof draft.aiName === 'string') setAiName(draft.aiName);
      if (draft.focus === 'buyer_side' || draft.focus === 'listing_side' || draft.focus === 'both') {
        setFocus(draft.focus);
      }
      if (typeof draft.specialty === 'string') setSpecialty(draft.specialty);
      if (typeof draft.city === 'string') setCity(draft.city);
      if (Array.isArray(draft.languages)) {
        const langs = draft.languages.filter(
          (l): l is string => typeof l === 'string' && LANG_OPTIONS.includes(l),
        );
        if (langs.length > 0) setLanguages(langs);
      }
      if (typeof draft.personalWhatsappE164 === 'string') {
        setPersonalWhatsappE164(draft.personalWhatsappE164);
      }
      if (typeof draft.listingUrl === 'string') setListingUrl(draft.listingUrl);
      if (draft.market && MARKET_CODES.includes(draft.market)) setChosenMarket(draft.market);
      if (
        typeof draft.step === 'string' &&
        (STEPS as readonly string[]).includes(draft.step) &&
        draft.step !== 'wow'
      ) {
        setStep(draft.step as Step);
      }
    } catch {
      // Corrupted draft: ignore, start fresh.
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId]);

  useEffect(() => {
    if (!hydrated.current) {
      hydrated.current = true; // skip the mount pass; restore effect owns it
      return;
    }
    if (step === 'wow') return; // completed: submit() already cleared the draft
    try {
      const draft: InterviewDraft = {
        step, name, aiName, focus, specialty, city, languages, personalWhatsappE164, listingUrl,
        market: chosenMarket,
      };
      window.localStorage.setItem(draftKey(userId), JSON.stringify(draft));
    } catch {
      // Storage full or blocked: persistence is best-effort.
    }
  }, [userId, step, name, aiName, focus, specialty, city, languages, personalWhatsappE164, listingUrl, chosenMarket]);

  const idx = STEPS.indexOf(step);
  const progress = ((idx + 1) / STEPS.length) * 100;
  // An error names one answer's value at the moment it was submitted, so it
  // goes stale the instant the agent acts on it. Two ways to act, two ways to
  // retire it. Without either, one rejection paints every screen the agent
  // visits until they submit again — including the five steps that do not
  // contain the field it names.
  //
  // (1) Any navigation the AGENT initiates. submit() routes with setStep
  //     directly and NOT through here, because that one move has to carry the
  //     error it just raised to the step that owns the field.
  const go = (s: Step) => {
    setError(null);
    setStep(s);
  };
  // (2) Editing the named field itself. Navigation alone does not cover this:
  //     the routed agent corrects the value in place and never calls go(), so
  //     the message would still be asserting that the value they just fixed is
  //     wrong.
  const clearErrorOwnedBy = (owner: Step) => {
    setError((prev) => (prev && interviewErrorStep(prev) === owner ? null : prev));
  };
  const market = chosenMarket ?? guessMarket(city, locale, timeZone);
  const normalizedPhone = personalWhatsappE164.trim()
    ? normalizePhoneE164(personalWhatsappE164, market)
    : null;
  // Only flag once the agent has typed something that could be a full number;
  // a half-typed local number should not shout at them on every keystroke.
  const phoneInvalid =
    personalWhatsappE164.trim().replace(/\D/g, '').length >= 8 && normalizedPhone === null;
  // Same module the server action parses with, so a paste the browser waves
  // through can no longer fail four steps later as an untyped generic error.
  const listingUrlInvalid =
    normalizeInterviewListingUrl(listingUrl) !== '' &&
    !interviewListingUrlSchema.safeParse(listingUrl).success;
  // `listing` is the one step that names its own field error inline, and the
  // routed alert below resolves invalid_listing_url to that same sentence. Both
  // fire together whenever the server rejects a URL the agent still has typed,
  // so let the inline copy win: it sits next to the input it describes.
  const errorStatedInline =
    step === 'listing' && listingUrlInvalid && error === 'invalid_listing_url';
  // The last screen of onboarding is a promise, so it must name something the
  // agent's role can do. A viewer inherits `paid` from the owner's plan and
  // would otherwise be sent to the new-listing form, which renders in full and
  // only refuses on submit. Send them to the read-only team roster instead.
  // Team checkout buyers (intent=team) return to welcome so #77's Team-setup
  // primary CTA resurfaces after finish-setup instead of listings/new.
  const wowCta = viewer
    ? { href: companyListingsHref, label: labels.wowCtaViewer }
    : teamIntent && paid && welcomeTeamHref
      ? { href: welcomeTeamHref, label: labels.wowCtaTeam ?? labels.wowCtaPaid }
      : paid && importedId
        ? {
            href: `${listingsNewHref}?importId=${encodeURIComponent(importedId)}`,
            label: labels.wowCtaImported ?? 'Review your imported listing',
          }
        : paid
          ? { href: listingsNewHref, label: labels.wowCtaPaid }
          : { href: billingHref, label: labels.wowCta };
  const title = labels.title ?? labels.metadataTitle;
  const motionTransition = reducedMotion
    ? { duration: 0 }
    : { type: 'spring' as const, stiffness: 340, damping: 32 };

  async function submit(url: string, opts?: { skipPhone?: boolean }) {
    setSubmitting(true);
    setError(null);
    let res: Awaited<ReturnType<typeof action>>;
    try {
      res = await action({
        displayName: name.trim(),
        focus: focus ?? 'both',
        specialty: specialty.trim() || undefined,
        city: city.trim(),
        market,
        languages,
        personalWhatsappE164: opts?.skipPhone ? '' : (normalizedPhone ?? ''),
        listingUrl: normalizeInterviewListingUrl(url) || undefined,
        locale,
        aiName: aiName.trim() || undefined,
      });
    } catch {
      setError('generic');
      setSubmitting(false);
      return;
    }
    setSubmitting(false);
    if (res.ok) {
      setImportedId(res.importId ?? null);
      try {
        window.localStorage.removeItem(draftKey(userId));
      } catch {
        // best-effort
      }
      go('wow');
      return;
    }
    // Every step submits from `phone`, so naming the field is not enough: send
    // the agent back to the step that owns it, or the message describes an
    // input they cannot see.
    const code = res.errorCode ?? 'generic';
    setError(code);
    const owner = interviewErrorStep(code);
    if (owner) setStep(owner); // not go(): this move must preserve `code`
  }

  const done = step === 'wow';

  return (
    <div className="relative mx-auto flex max-w-xl flex-col gap-6 px-4 py-10">
      {/* The mobile tab bar can leave the interview mid-flow, so phones get a
          note that setup is unfinished — until it isn't. */}
      {!done && labels.unfinishedBanner && (
        <p className="rounded-xl border border-sand-300/20 bg-sand-300/[0.06] px-4 py-3 text-sm leading-relaxed text-sand-100 lg:hidden">
          {labels.unfinishedBanner}
        </p>
      )}
      <div className="space-y-3">
        <div
          className="h-1 overflow-hidden rounded-full bg-white/[0.06]"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={Math.round(progress)}
        >
          <motion.div
            className="h-full rounded-full bg-sand-300/70"
            initial={false}
            animate={{ width: `${progress}%` }}
            transition={motionTransition}
          />
        </div>
        <p className="text-center font-mono text-xs tabular-nums text-neutral-400">
          {idx + 1} / {STEPS.length}
        </p>
      </div>

      <motion.div
        initial={reducedMotion ? false : { opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        transition={motionTransition}
      >
        <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
          {done ? labels.wowTitle : title}
        </h1>
        {!done && (
          <p className="mt-2 text-sm leading-relaxed text-neutral-400">{labels.intro}</p>
        )}
      </motion.div>

      <div className="min-h-[220px]">
        <AnimatePresence mode={reducedMotion ? 'sync' : 'wait'} initial={false}>
          <motion.div
            key={step}
            variants={reducedMotion ? undefined : stepVariants}
            initial={reducedMotion ? false : 'enter'}
            animate="center"
            exit={reducedMotion ? undefined : 'exit'}
            transition={motionTransition}
          >
            {step === 'name' && (
              <form
                method="post"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (name.trim().length >= 2) go(nextStep('name'));
                }}
              >
                <Question prompt={labels.nameQ}>
                  <input
                    id="interview-name"
                    aria-label={labels.nameLabel ?? labels.nameQ}
                    autoFocus
                    autoComplete="name"
                    value={name}
                    onChange={(e) => {
                      setName(e.target.value);
                      clearErrorOwnedBy('name');
                    }}
                    className={`${APP_INPUT} py-2.5`}
                  />
                  <label className="mt-3 grid gap-1.5">
                    <span className="text-xs font-medium text-neutral-300">
                      {labels.aiName}
                    </span>
                    <input
                      id="interview-ai-name"
                      name="aiName"
                      type="text"
                      maxLength={40}
                      aria-label={labels.aiName}
                      value={aiName}
                      placeholder={labels.aiNamePlaceholder}
                      onChange={(e) => setAiName(e.target.value)}
                      className={`${APP_INPUT} py-2.5`}
                    />
                    <span className="text-xs leading-snug text-neutral-400">
                      {labels.aiNameHint}
                    </span>
                  </label>
                  <NextBtn type="submit" disabled={name.trim().length < 2} label={labels.next} />
                </Question>
              </form>
            )}

            {step === 'listing' && (
              <form
                method="post"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!listingUrlInvalid) go(nextStep('listing'));
                }}
              >
                <Question prompt={labels.listingQ}>
                  {/* This message is the ONLY thing that explains the disabled
                      Next below it, so it has to be announced and bound to the
                      field: unlabelled, a screen-reader user meets a dead button
                      with no stated reason. */}
                  <input
                    aria-label={labels.listingLabel ?? labels.listingQ}
                    aria-invalid={listingUrlInvalid}
                    aria-describedby={
                      listingUrlInvalid ? 'interview-listing-error' : 'interview-listing-help'
                    }
                    value={listingUrl}
                    placeholder={labels.listingPlaceholder}
                    onChange={(e) => {
                      setListingUrl(e.target.value);
                      clearErrorOwnedBy('listing');
                    }}
                    className={`${APP_INPUT} py-2.5`}
                  />
                  <p id="interview-listing-help" className="text-xs leading-snug text-neutral-400">
                    {labels.listingHelp}
                  </p>
                  {listingUrlInvalid && (
                    <p id="interview-listing-error" role="alert" className="text-sm text-rose-300">
                      {labels.errorInvalidListing}
                    </p>
                  )}
                  <Row>
                    <BackBtn label={labels.back} onClick={() => go(prevStep('listing'))} />
                    <button
                      type="button"
                      onClick={() => {
                        setListingUrl('');
                        go(nextStep('listing'));
                      }}
                      className={`${APP_BTN_GHOST} underline underline-offset-4`}
                    >
                      {labels.listingSkip}
                    </button>
                    <NextBtn
                      type="submit"
                      disabled={listingUrlInvalid}
                      label={labels.next}
                    />
                  </Row>
                </Question>
              </form>
            )}

            {step === 'focus' && (
              <form
                method="post"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (focus) go(nextStep('focus'));
                }}
              >
                <Question prompt={labels.focusQ}>
                  <div className="flex flex-wrap gap-2">
                    {(['buyer_side', 'listing_side', 'both'] as Focus[]).map((f) => (
                      <button
                        key={f}
                        type="button"
                        aria-pressed={focus === f}
                        onClick={() => setFocus(f)}
                        className={`min-h-10 rounded-lg border px-4 py-2 text-sm font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 ${focus === f ? 'border-sand-300/50 bg-sand-300/[0.12] text-sand-100' : 'border-white/[0.08] bg-surface-elevated text-neutral-300 hover:border-white/[0.16] hover:bg-surface-hover'}`}
                      >
                        {f === 'buyer_side' ? labels.focusBuyer : f === 'listing_side' ? labels.focusListing : labels.focusBoth}
                      </button>
                    ))}
                  </div>
                  <label className="mt-3 grid gap-1.5">
                    <span className="text-xs font-medium text-neutral-300">
                      {labels.specialtyLabel}
                    </span>
                    <input
                      value={specialty}
                      placeholder={labels.specialtyPlaceholder}
                      onChange={(e) => setSpecialty(e.target.value)}
                      className={`${APP_INPUT} py-2.5`}
                    />
                    <span className="text-xs leading-snug text-neutral-400">
                      {labels.specialtyHelp}
                    </span>
                  </label>
                  <Row>
                    <BackBtn label={labels.back} onClick={() => go(prevStep('focus'))} />
                    <NextBtn type="submit" disabled={!focus} label={labels.next} />
                  </Row>
                </Question>
              </form>
            )}

            {step === 'where' && (
              <form
                method="post"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (city.trim().length >= 1) go(nextStep('where'));
                }}
              >
                <Question prompt={labels.whereQ}>
                  <input
                    aria-label={labels.cityLabel ?? labels.whereQ}
                    autoFocus
                    value={city}
                    placeholder={labels.wherePlaceholder}
                    onChange={(e) => {
                      setCity(e.target.value);
                      clearErrorOwnedBy('where');
                    }}
                    className={`${APP_INPUT} py-2.5`}
                  />
                  <Row>
                    <BackBtn label={labels.back} onClick={() => go(prevStep('where'))} />
                    <NextBtn type="submit" disabled={city.trim().length < 1} label={labels.next} />
                  </Row>
                </Question>
              </form>
            )}

            {step === 'lang' && (
              <form
                method="post"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (languages.length > 0) go(nextStep('lang'));
                }}
              >
                <Question prompt={labels.langQ}>
                  <div className="flex flex-wrap gap-2">
                    {LANG_OPTIONS.map((code) => {
                      const on = languages.includes(code);
                      return (
                        <button
                          key={code}
                          type="button"
                          aria-pressed={on}
                          onClick={() => setLanguages((prev) => (on ? prev.filter((c) => c !== code) : [...prev, code]))}
                          className={`min-h-10 rounded-lg border px-4 py-2 text-sm font-medium transition-colors duration-150 ease-out focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 ${on ? 'border-sand-300/50 bg-sand-300/[0.12] text-sand-100' : 'border-white/[0.08] bg-surface-elevated text-neutral-300 hover:border-white/[0.16] hover:bg-surface-hover'}`}
                        >
                          {LANG_NAME[code]}
                        </button>
                      );
                    })}
                  </div>
                  <label className="mt-3 grid gap-1.5">
                    <span className="text-xs font-medium text-neutral-300">{labels.marketLabel}</span>
                    <select
                      value={market}
                      onChange={(e) => setChosenMarket(e.target.value as MarketCode)}
                      className={`${APP_INPUT} py-2.5`}
                    >
                      {MARKET_CODES.map((code) => (
                        <option key={code} value={code}>
                          {marketLabels[code]}
                        </option>
                      ))}
                    </select>
                    <span className="text-xs leading-snug text-neutral-400">{labels.marketHelp}</span>
                  </label>
                  <Row>
                    <BackBtn label={labels.back} onClick={() => go(prevStep('lang'))} />
                    <NextBtn type="submit" disabled={languages.length === 0} label={labels.next} />
                  </Row>
                </Question>
              </form>
            )}

            {step === 'phone' && (() => {
              const phoneEmpty = personalWhatsappE164.trim() === '';
              const canSubmitPhone =
                !submitting &&
                (whatsappEnabled
                  ? Boolean(normalizedPhone)
                  : phoneEmpty || Boolean(normalizedPhone));
              return (
                <form
                  method="post"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (canSubmitPhone) void submit(listingUrl);
                  }}
                >
                  <Question prompt={labels.phoneQ}>
                    <input
                      aria-label={labels.phoneLabel ?? labels.phoneQ}
                      aria-describedby={phoneInvalid ? 'interview-phone-error' : 'interview-phone-help'}
                      aria-invalid={phoneInvalid || undefined}
                      autoFocus
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      name="tel"
                      value={personalWhatsappE164}
                      placeholder={labels.phonePlaceholder}
                      onChange={(e) => {
                        setPersonalWhatsappE164(e.target.value);
                        clearErrorOwnedBy('phone');
                      }}
                      className={`${APP_INPUT} py-2.5`}
                    />
                    <p id="interview-phone-help" className="text-xs leading-snug text-neutral-400">
                      {normalizedPhone
                        ? `${labels.phoneSavedAs} ${normalizedPhone} (${marketLabels[market]})`
                        : labels.phoneHelp}
                    </p>
                    {phoneInvalid && (
                      <p id="interview-phone-error" role="alert" className="text-sm text-rose-300">
                        {labels.errorInvalidPhone}
                      </p>
                    )}
                    <Row>
                      <BackBtn label={labels.back} onClick={() => go(prevStep('phone'))} />
                      {!whatsappEnabled && (
                        <button
                          type="button"
                          disabled={submitting}
                          onClick={() => {
                            setPersonalWhatsappE164('');
                            void submit(listingUrl, { skipPhone: true });
                          }}
                          className={`${APP_BTN_GHOST} underline underline-offset-4`}
                        >
                          {labels.phoneSkip ?? 'Skip for now'}
                        </button>
                      )}
                      <NextBtn
                        type="submit"
                        disabled={!canSubmitPhone}
                        label={submitting ? labels.saving : labels.next}
                      />
                    </Row>
                  </Question>
                </form>
              );
            })()}

            {step === 'wow' && (
              <div className="flex flex-col gap-4">
                <div className="relative overflow-hidden rounded-2xl border border-white/[0.08] bg-surface">
                  {sampleVideoUrl ? (
                    <video
                      src={sampleVideoUrl}
                      controls
                      autoPlay
                      muted
                      playsInline
                      className="aspect-video w-full"
                    />
                  ) : (
                    <div className="flex aspect-video w-full items-center justify-center bg-canvas text-sm text-neutral-400">
                      …
                    </div>
                  )}
                  <div className="absolute left-4 top-4 rounded-lg border border-white/[0.08] bg-canvas/85 px-3 py-2 backdrop-blur-sm">
                    <div className="text-xs font-medium text-sand-200">{name}</div>
                    <div className="text-sm text-neutral-100">{city}</div>
                  </div>
                </div>
                <p className="text-sm leading-relaxed text-neutral-400">{labels.wowSubtitle}</p>
                {/* A full load: the app's menu is not part of the interview's layout. */}
                <a
                  href={wowCta.href}
                  className={`${APP_BTN_PRIMARY} w-fit`}
                >
                  {wowCta.label}
                </a>
              </div>
            )}
          </motion.div>
        </AnimatePresence>
      </div>

      {/* Outside the step switch on purpose: submit routes the agent to the
          step that owns the offending field, so the message has to survive
          that move and render wherever they land. */}
      {error && !errorStatedInline && (
        <p role="alert" className="text-sm text-rose-300">
          {interviewErrorMessage(error, labels)}
        </p>
      )}
    </div>
  );
}

function Question({ prompt, children }: { prompt: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3">
      <p className="text-base text-neutral-100">{prompt}</p>
      {children}
    </div>
  );
}
function Row({ children }: { children: React.ReactNode }) {
  return <div className="mt-4 flex items-center justify-between gap-3">{children}</div>;
}
function NextBtn({
  label,
  onClick,
  disabled,
  type = 'button',
}: {
  label: string;
  onClick?: () => void;
  disabled?: boolean;
  type?: 'button' | 'submit';
}) {
  return (
    <button
      type={type}
      onClick={onClick}
      disabled={disabled}
      className={APP_BTN_PRIMARY}
    >
      {label}
    </button>
  );
}
function BackBtn({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`${APP_BTN_GHOST} underline underline-offset-4`}
    >
      {label}
    </button>
  );
}
