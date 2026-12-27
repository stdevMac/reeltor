import Link from "next/link";
import { eq } from "drizzle-orm";
import { getTranslations, setRequestLocale } from "next-intl/server";
import { db, whatsappSessions } from "@reeltor/db";
import { getAgentProfileByUserId } from "@reeltor/listings";
import { ensureUserCached as ensureUser } from "@/lib/ensure-user";
import { mapDisconnectReasonKey } from "@/lib/whatsapp-disconnect";
import { isWhatsappPaired } from "../listings/[id]/_pairing";
import { phonesMatch } from "../settings/schema";
import { ConnectButton } from "./_components/connect-button";
import { DisconnectButton } from "./_components/disconnect-button";
import { PersonalNumberForm } from "./_components/personal-number-form";
import { WhatsappTrustCard } from "./_components/whatsapp-trust-card";
import { WhatsappRoleFlow } from "./_components/whatsapp-role-flow";
import { savePersonalWhatsappNumberAction } from "./_actions";
import { connectionStatusKey, showJustConnectedBanner } from "./connection-chrome";
import { HelpLink } from "@/components/help-link";
import { Check, Circle } from "@phosphor-icons/react/dist/ssr";
import { APP_BADGE, APP_CARD, APP_EYEBROW, APP_PANEL } from "@/components/app-chrome";
import { formatLocalClock } from "@/lib/day-range";
import {
  resolveSupportChannel,
  type SupportPlan,
} from "@/lib/support-channel";
import { getInstanceConfig } from "@/lib/instance-config";
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from "@/components/instance-provider";
import { EvolutionQrPanel } from "./_components/evolution-qr-panel";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "nav" });
  return { title: t("whatsapp") };
}

export const dynamic = "force-dynamic";

type ConnState = "connected" | "disconnected" | "no_session";

export function deriveState(
  row: typeof whatsappSessions.$inferSelect | undefined,
): ConnState {
  if (!row) return "no_session";
  // A disconnect reason is authoritative — identifiers (phoneNumberId/workJid)
  // are deliberately retained after disconnect so Reconnect can reuse them, so
  // they must NOT keep us in 'connected'. This mirrors isWhatsappPaired
  // (listings/[id]/_pairing.ts), which the activation checklist uses; keeping
  // the two in sync stops the page and the checklist contradicting each other.
  if (row.lastDisconnectReason) return "disconnected";
  if (isWhatsappPaired(row)) return "connected";
  return "no_session";
}

function formatDate(d: Date | null, locale: string, timeZone?: string | null): string {
  if (!d) return "—";
  return formatLocalClock(locale, timeZone || "UTC", d, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default async function WhatsappPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    error?: string;
    connected?: string;
    numberError?: string;
    numberSaved?: string;
    sameNumber?: string;
  }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const {
    error: connectError,
    connected,
    numberError,
    numberSaved,
    sameNumber: sameNumberParam,
  } = await searchParams;
  const [t, tCommon, tHelp, instance] = await Promise.all([
    getTranslations({ locale, namespace: "whatsapp" }),
    getTranslations({ locale, namespace: "common" }),
    getTranslations({ locale, namespace: "help" }),
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
  ]);
  const waTransport = instance.capabilities.messaging.whatsapp;
  const telegramActive = instance.capabilities.messaging.telegram;
  const brand = instance.productName || "Realtor";
  const user = await ensureUser();
  const profile = await getAgentProfileByUserId(user.id);
  const [session] = await db
    .select()
    .from(whatsappSessions)
    .where(eq(whatsappSessions.userId, user.id));

  const state = deriveState(session);
  const support = resolveSupportChannel({
    plan: "solo" as SupportPlan,
    timezone: profile?.timezone ?? null,
  });
  const contactHref = support.emailHref;

  const hasPersonalNumber = Boolean(profile?.personalWhatsappE164);
  const preflightReady = hasPersonalNumber;

  // H7: personal == business → sameNumberMode in wa-runner (email-only
  // escalations). Detect from live data OR the kapso/return redirect flag so
  // the banner cannot be silent for cohort-one solo agents.
  const businessPhone =
    session?.displayPhoneNumber?.trim() || session?.workJid?.trim() || null;
  const sameNumberMode =
    sameNumberParam === "1" ||
    phonesMatch(profile?.personalWhatsappE164, businessPhone);

  // The personal number can now be entered inline (no Settings detour). The
  // editable field lives in ONE place at a time so two inputs never fight over
  // the same value: in the connect panel when it's the thing blocking pairing
  // (no number yet, not connected), otherwise in the "Your personal number"
  // card on the right where it doubles as the edit-later affordance.
  const numberFormInConnectPanel =
    waTransport !== "disabled" && state !== "connected" && !hasPersonalNumber;
  const saveNumberAction = savePersonalWhatsappNumberAction.bind(null, locale);
  const numberErrorMessage =
    numberError === "invalid_phone"
      ? t("numberInvalid")
      : numberError === "same_number"
        ? t("numberSameAsBusiness", { brand })
        : numberError === "generic"
          ? t("numberSaveError")
          : null;
  const numberSavedMessage = numberSaved === "1" ? t("numberSaved") : null;

  const statusKey = connectionStatusKey(state, sameNumberMode);
  const showJustConnected = showJustConnectedBanner(connected, state, sameNumberMode);
  const stateLabel = t(statusKey);

  return (
    <section className="max-w-4xl">
      <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 sm:text-4xl">
        {sameNumberMode && state === "connected"
          ? t("titleSameNumberFallback")
          : state === "connected"
            ? t("titleConnected")
            : t("title")}
      </h1>
      <p className="mt-3 max-w-[62ch] text-sm leading-relaxed text-neutral-400">
        {t("subtitle", { brand })}
      </p>
      <HelpLink
        locale={locale}
        slug={'connect-whatsapp'}
        label={tHelp("learnMore")}
        className="mt-4"
      />

      {/* Messaging Channels Overview (Web Chat + Telegram + Meta Cloud / Evolution) */}
      <div className="mt-6 grid gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.04] p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-neutral-100">
              {t("channels.webChatTitle")}
            </span>
            <span className="rounded-md bg-emerald-400/15 px-2 py-0.5 text-xs font-medium text-emerald-200">
              {t("channels.webChatBadge")}
            </span>
          </div>
          <p className="mt-1.5 text-xs text-neutral-400">
            {t("channels.webChatDesc")}
          </p>
        </div>

        <div className={APP_CARD + " p-4"}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-neutral-100">
              {t("channels.telegramTitle")}
            </span>
            <span
              className={`rounded-md px-2 py-0.5 text-xs font-medium ${
                telegramActive
                  ? "bg-emerald-400/15 text-emerald-200"
                  : "bg-surface-elevated text-neutral-400"
              }`}
            >
              {telegramActive ? t("channels.statusActive") : t("channels.statusOptional")}
            </span>
          </div>
          <p className="mt-1.5 text-xs text-neutral-400">
            {telegramActive ? (
              t("channels.telegramActiveDesc")
            ) : (
              <>
                {t("channels.telegramSetupHint")}{" "}
                <Link
                  href={`/${locale}/app/settings?tab=integrations`}
                  className="font-medium text-sand-200 underline underline-offset-2 hover:text-sand-100"
                >
                  {t("channels.openIntegrationsLink")}
                </Link>
              </>
            )}
          </p>
        </div>

        <div className={APP_CARD + " p-4"}>
          <div className="flex items-center justify-between gap-2">
            <span className="text-sm font-medium text-neutral-100">
              {t("channels.whatsappTitle")}
            </span>
            <span className={`${APP_BADGE} border-sand-300/25 bg-sand-300/15 text-sand-200`}>
              {waTransport === "meta-cloud"
                ? t("channels.metaCloudShort")
                : waTransport === "evolution"
                  ? t("channels.evolutionShort")
                  : t("channels.statusNotConfigured")}
            </span>
          </div>
          <p className="mt-1.5 text-xs text-neutral-400">
            {waTransport === "meta-cloud" ? (
              t("channels.metaCloudDesc")
            ) : waTransport === "evolution" ? (
              t("channels.evolutionActiveDesc")
            ) : (
              <>
                {t("channels.whatsappSetupHint")}{" "}
                <Link
                  href={`/${locale}/app/settings?tab=integrations`}
                  className="font-medium text-sand-200 underline underline-offset-2 hover:text-sand-100"
                >
                  {t("channels.openIntegrationsLink")}
                </Link>
              </>
            )}
          </p>
        </div>
      </div>

      {waTransport === "evolution" && (
        <EvolutionQrPanel locale={locale} initialPaired={state === "connected"} />
      )}

      {/* Connection failure surfaced from the Kapso return redirect — the user
          lands back here with a reason-specific message + the Connect button
          to retry, instead of a dead 500 page. Unknown codes fall back to the
          generic message. */}
      {connectError && (
        <div
          role="alert"
          className="mt-6 rounded-2xl border border-rose-400/30 bg-rose-500/[0.06] px-5 py-4 text-sm leading-relaxed text-rose-200"
        >
          {connectError === "missing_phone"
            ? t("connectErrorMissingPhone")
            : connectError === "config"
              ? t("connectErrorConfig")
              : connectError === "webhook"
                ? t("connectErrorWebhook")
                : t("connectError")}
          {/* Operator-side errors tell the agent to "write to us" — give them a
              real way to do it. No /contact route exists, so use the brand
              mailto used elsewhere (pricing/marketing). */}
          {(connectError === "config" || connectError === "webhook") && (
            <a
              href={contactHref}
              className="mt-2 inline-block text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
            >
              {t("contactSupportCta")}
            </a>
          )}
        </div>
      )}

      {/* First-connection acknowledgment: the Kapso return redirects with
          ?connected=1; show a one-time success banner so the agent knows
          the pairing took effect. */}
      {showJustConnected && (
        <div className="mt-6 rounded-2xl border border-emerald-400/30 bg-emerald-500/[0.06] px-5 py-4 text-sm leading-relaxed text-emerald-200">
          {t("justConnected")}
        </div>
      )}

      {/* H7: sameNumberMode — escalations fall back to email forever when the
          personal handoff number is not distinct from the business number.
          Never leave this silent: the green "connected" state would otherwise
          imply WhatsApp escalations still work. */}
      {sameNumberMode && (
        <div
          role="alert"
          className="mt-6 rounded-2xl border border-amber-400/30 bg-amber-500/[0.06] px-5 py-4 text-sm leading-relaxed text-amber-100"
        >
          {t("sameNumberBanner")}
        </div>
      )}

      <div className="mt-8">
        <WhatsappTrustCard
          title={t("trustTitle", { brand })}
          items={[
            t("trustReplyScope", { brand }),
            t("trustTakeover", { brand }),
            t("trustPersonalNumber", { brand }),
          ]}
        />
      </div>

      {/* Connection state */}
      <div className="mt-10 grid grid-cols-1 gap-6 md:grid-cols-12">
        <div className="md:col-span-7">
          <div className={`${APP_CARD} p-7 md:p-8`}>
            <div className="flex flex-wrap items-baseline justify-between gap-4">
              <span
                role="status"
                className={
                  "inline-flex items-center gap-2 text-sm font-medium " +
                  (sameNumberMode && state === "connected"
                    ? "text-amber-100"
                    : state === "connected"
                      ? "text-sand-100"
                      : state === "disconnected"
                        ? "text-rose-300"
                        : "text-neutral-300")
                }
              >
                <span
                  aria-hidden="true"
                  className={
                    "inline-block h-1.5 w-1.5 rounded-full " +
                    (sameNumberMode && state === "connected"
                      ? "bg-amber-300"
                      : state === "connected"
                        ? "bg-sand-200"
                        : state === "disconnected"
                          ? "bg-rose-400"
                          : "bg-neutral-500")
                  }
                />
                {stateLabel}
              </span>
              {session?.lastConnectedAt && (
                <span className={`${APP_EYEBROW} tabular-nums text-neutral-400`}>
                  {t("lastConnectedAt", {
                    date: formatDate(session.lastConnectedAt, locale, profile?.timezone),
                  })}
                </span>
              )}
            </div>

            {session?.workJid && (
              <div className="mt-4 font-mono text-xs tabular-nums text-neutral-300">
                {session.workJid.split("@")[0]?.replace(/^/, "+")}
              </div>
            )}

            {session?.lastDisconnectReason && state !== "connected" && (
              <p className="mt-3 font-mono text-xs text-rose-300/90">
                {t(
                  `disconnectReason.${mapDisconnectReasonKey(session.lastDisconnectReason)}` as "disconnectReason.unknown",
                  { brand },
                )}
              </p>
            )}

            <div className="mt-8">
              {state === "connected" ? (
                <div className="space-y-4">
                  <p className="text-sm leading-relaxed text-neutral-300">
                    {sameNumberMode
                      ? t("connectedBodySameNumber", { brand })
                      : t("connectedBody", { brand })}
                  </p>
                  {session?.displayPhoneNumber && (
                    <div className="font-mono text-sm tabular-nums text-neutral-100">
                      {session.displayPhoneNumber}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-3 pt-2">
                    {/* When connected, the primary action is to re-auth (secondary
                        styling — don't compete with the primary connected state). */}
                    <ConnectButton
                      locale={locale}
                      label={t("reconnectCta")}
                      redirectingLabel={t("redirecting")}
                      connectedLabel={t("justConnected")}
                      errorLabel={t("connectError")}
                      configLabel={t("connectErrorConfig")}
                      rateLimitedLabel={t("rateLimited")}
                      numberInUseLabel={t("connectErrorNumberInUse")}
                      contactHref={contactHref}
                      contactSupportLabel={t("contactSupportCta")}
                      variant="secondary"
                    />
                    <DisconnectButton
                      label={t("disconnect")}
                      confirmMessage={t("disconnectConfirm", { brand })}
                      confirmLabel={tCommon("confirm")}
                      cancelLabel={tCommon("cancel")}
                      errorMessage={t("disconnectError")}
                    />
                  </div>
                </div>
              ) : (
                <div className="space-y-4">
                  <p className="text-sm leading-relaxed text-neutral-300">
                    {t("connectIntro", { brand })}
                  </p>

                  <ol className="grid gap-3 sm:grid-cols-2">
                    <li className="rounded-xl border border-sand-300/20 bg-sand-300/[0.04] p-4">
                      <p className="text-sm font-semibold text-sand-100">
                        {t("privateNumberStepTitle")}
                      </p>
                      <p className="mt-1.5 text-xs leading-relaxed text-neutral-400">
                        {t("privateNumberStepBody", { brand })}
                      </p>
                    </li>
                    <li className={APP_PANEL}>
                      <p className="text-sm font-semibold text-neutral-100">
                        {t("buyerNumberStepTitle")}
                      </p>
                      <p className="mt-1.5 text-xs leading-relaxed text-neutral-400">
                        {t("buyerNumberStepBody", { brand })}
                      </p>
                    </li>
                  </ol>

                  <WhatsappRoleFlow
                    ariaLabel={t("roleFlowAria")}
                    buyerLabel={t("roleFlowBuyer")}
                    assistantLabel={t("roleFlowAssistant")}
                    escalationLabel={t("roleFlowEscalation")}
                    privateAlertDetail={t("roleFlowPrivateAlert")}
                  />

                  {/* UI preflight — personal number is required for hand-offs
                      before Connect is shown. The connect API does not enforce
                      this; Kapso `missing_phone` is a missing phone_number_id. */}
                  <div className={`${APP_PANEL} p-5`}>
                    <p className={`${APP_EYEBROW} text-neutral-400`}>
                      {t("preflightTitle")}
                    </p>
                    <ul className="mt-3 space-y-2">
                      <PreflightItem
                        done={hasPersonalNumber}
                        label={
                          hasPersonalNumber
                            ? t("preflightNumberDone")
                            : t("preflightNumberTodo")
                        }
                      />
                    </ul>
                    {!hasPersonalNumber && (
                      <p className="mt-3 text-xs leading-relaxed text-neutral-400">
                        {t("preflightNumberHint", { brand })}
                      </p>
                    )}
                  </div>

                  {waTransport === "disabled" ? (
                    // No transport: the connect API can only answer
                    // whatsapp_disabled, so say what is missing instead.
                    <p
                      data-testid="whatsapp-not-configured"
                      className="text-sm leading-relaxed text-neutral-300"
                    >
                      {t("channels.whatsappSetupHint")}{" "}
                      <Link
                        href={`/${locale}/app/settings?tab=integrations`}
                        className="font-medium text-sand-200 underline underline-offset-2 hover:text-sand-100"
                      >
                        {t("channels.openIntegrationsLink")}
                      </Link>
                    </p>
                  ) : preflightReady ? (
                    <ConnectButton
                      locale={locale}
                      label={t("connectCta")}
                      redirectingLabel={t("redirecting")}
                      connectedLabel={t("justConnected")}
                      errorLabel={t("connectError")}
                      configLabel={t("connectErrorConfig")}
                      rateLimitedLabel={t("rateLimited")}
                      numberInUseLabel={t("connectErrorNumberInUse")}
                      contactHref={contactHref}
                      contactSupportLabel={t("contactSupportCta")}
                    />
                  ) : (
                    <PersonalNumberForm
                      action={saveNumberAction}
                      defaultValue=""
                      ariaLabel={t("numberFieldLabel")}
                      placeholder="+5491133334444"
                      saveLabel={t("saveNumberCta")}
                      savingLabel={t("savingNumber")}
                      errorMessage={numberErrorMessage}
                      savedMessage={null}
                    />
                  )}
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="md:col-span-5">
          <h3 className={`${APP_EYEBROW} text-neutral-400`}>
            {t("personalNumberLabel")}
          </h3>
          <div className={`mt-3 ${APP_CARD} p-7`}>
            {numberFormInConnectPanel ? (
              // The editable field is currently up in the connect panel (no
              // number yet, not connected) — keep this card informational so two
              // inputs aren't bound to the same value at once.
              <>
                <div className="font-mono text-xs text-neutral-400">—</div>
                <p className="mt-3 text-sm leading-relaxed text-neutral-400">
                  {t("personalNumberHint", { brand })}
                </p>
              </>
            ) : (
              <PersonalNumberForm
                action={saveNumberAction}
                defaultValue={profile?.personalWhatsappE164 ?? ""}
                ariaLabel={t("numberFieldLabel")}
                placeholder="+5491133334444"
                saveLabel={t("saveNumberCta")}
                savingLabel={t("savingNumber")}
                hint={t("personalNumberHint", { brand })}
                errorMessage={numberErrorMessage}
                savedMessage={numberSavedMessage}
              />
            )}
            <Link
              href={`/${locale}/app/settings`}
              className="mt-4 inline-flex min-h-9 items-center gap-2 text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100"
            >
              {t("settingsCta")}
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}

function PreflightItem({ done, label }: { done: boolean; label: string }) {
  return (
    <li className="flex items-center gap-2.5 text-sm">
      <span
        aria-hidden="true"
        className={
          "flex h-5 w-5 items-center justify-center rounded-full " +
          (done
            ? "bg-sand-300/15 text-sand-200"
            : "border border-white/15 text-neutral-500")
        }
      >
        {done ? (
          <Check size={12} weight="bold" aria-hidden="true" />
        ) : (
          <Circle size={12} weight="regular" aria-hidden="true" />
        )}
      </span>
      <span className={done ? "text-neutral-200" : "text-neutral-400"}>
        {label}
      </span>
    </li>
  );
}
