import Link from 'next/link';
import { notFound } from 'next/navigation';
import { isUuid } from '@/lib/uuid';
import { and, desc, eq } from 'drizzle-orm';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { getInstanceConfig } from '@/lib/instance-config';
import { agentProfile, db, videos, whatsappSessions } from '@reeltor/db';
import { getCoverPhotos } from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { env } from '@/env';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { markConversationReadOnOpen } from '@/lib/inbox-read-state';
import {
  clampTranscriptLimit,
  getConversationWithMessages,
  TRANSCRIPT_MAX_WINDOW,
  TRANSCRIPT_PAGE_SIZE,
} from '@/lib/threads';
import { setModeAction } from '../_actions';
import { formatBuyerLabel, formatBuyerPhone } from '@/lib/lead-temperature';
import { buildWhatsAppShareText } from '@/app/[locale]/app/_components/share-text';
import { ComposeBar } from './_components/compose-bar';
import { actionsForMode } from '../_components/actions-for-mode';
import { LeadContext } from './_components/lead-context';
import { messageAuthor } from '@/lib/message-author';
import { outboundDeliveryStatus } from '@/lib/outbound-delivery-status';
import { AudioMessage } from './_components/audio-message';
import { extractEscalationAsk, isVoicePlaceholderBody } from '@/lib/inbox-format';
import { Microphone } from '@phosphor-icons/react/dist/ssr';
import { ViewingCard } from '../ViewingCard';
import { HelpLink } from '@/components/help-link';
import { isWhatsappPaired } from '../../listings/[id]/_pairing';
import { resolveReengageTemplateConfigured } from '@/lib/reengage-template-config';
import { formatLocalClock } from '@/lib/day-range';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('inbox') };
}


type ConversationMode =
  | 'auto'
  | 'escalated'
  | 'awaiting_agent'
  | 'reply_pending_approval'
  | 'taken_over'
  | 'paused'
  | 'opted_out'
  | 'web_only';

const MODE_CLS: Record<ConversationMode, string> = {
  auto: 'border-sand-300/40 bg-sand-300/[0.06] text-sand-100',
  escalated: 'border-sand-300/55 bg-sand-300/[0.12] text-sand-50',
  awaiting_agent: 'border-sand-300/55 bg-sand-300/[0.12] text-sand-50',
  reply_pending_approval: 'border-sand-300/55 bg-sand-300/[0.12] text-sand-50',
  taken_over: 'border-white/15 bg-white/[0.04] text-neutral-200',
  paused: 'border-white/10 bg-white/[0.015] text-neutral-400',
  opted_out: 'border-white/10 bg-white/[0.015] text-neutral-500',
  web_only: 'border-sand-300/30 bg-sand-300/[0.04] text-sand-200',
};

function fmtTime(locale: string, timeZone: string, d: Date): string {
  return formatLocalClock(locale, timeZone, d);
}


export default async function ConversationDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; id: string }>;
  searchParams: Promise<{ msgs?: string }>;
}) {
  const { locale, id } = await params;
  const { msgs: msgsParam } = await searchParams;
  setRequestLocale(locale);
  const [tInbox, tShare, tLeads, tListings, tHelp, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'inbox' }),
    getTranslations({ locale, namespace: 'share' }),
    getTranslations({ locale, namespace: 'leads' }),
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'help' }),
    getInstanceConfig().catch(() => null),
  ]);
  const brand = instance?.productName || 'Realtor';
  if (!isUuid(id)) notFound();
  const user = await ensureUser();
  const transcriptWindow = clampTranscriptLimit(
    Number.parseInt(msgsParam ?? '', 10),
  );
  const detail = await getConversationWithMessages(user.id, id, transcriptWindow);
  if (!detail) notFound();
  // INBOX-01: ownership is already proven by getConversationWithMessages
  // returning a row, so this cannot be used to touch someone else's thread.
  const { conversation, listing, messages, hasEarlierMessages } = detail;

  const [, [profile], [waSession]] = await Promise.all([
    markConversationReadOnOpen(user.id, id),
    db
      .select({ tz: agentProfile.timezone })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1),
    db
      .select({
        workJid: whatsappSessions.workJid,
        lastConnectedAt: whatsappSessions.lastConnectedAt,
        lastDisconnectReason: whatsappSessions.lastDisconnectReason,
      })
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, user.id))
      .limit(1),
  ]);
  const agentTz = profile?.tz ?? 'UTC';
  const isPaired = isWhatsappPaired(waSession);
  const isOptedOut = conversation.mode === 'opted_out';
  const reengageTemplateConfigured = resolveReengageTemplateConfigured();

  // ── Lead-context panel data ──────────────────────────────────────────────
  // Cover photo thumbnail + latest ready video publicSlug are fetched in
  // parallel — neither depends on the other.
  let thumbnailUrl: string | null = null;
  let videoPublicSlug: string | null = null;
  if (listing) {
    const [coverKeys, latestReadyVideo] = await Promise.all([
      getCoverPhotos([listing.id]),
      db
        .select({ publicSlug: videos.publicSlug })
        .from(videos)
        .where(
          and(
            eq(videos.listingId, listing.id),
            eq(videos.status, 'ready'),
          ),
        )
        .orderBy(desc(videos.createdAt))
        .limit(1)
        .then((rows) => rows[0] ?? null),
    ]);
    const r2Key = coverKeys[listing.id];
    if (r2Key) {
      thumbnailUrl = await publicDownload(r2Key, 3600).catch(() => null);
    }
    videoPublicSlug = latestReadyVideo?.publicSlug ?? null;
  }

  // Buyer phone digits for the WA share href (strip @s.whatsapp.net + non-digits).
  const buyerPhone = formatBuyerPhone(conversation.buyerJid);
  const buyerPhoneDigits = buyerPhone ? buyerPhone.replace(/\D/g, '') : null;

  // Absolute public video URL and WA share text — computed server-side so
  // the env import stays server-only (never crosses RSC boundary).
  const videoPublicUrl = videoPublicSlug
    ? `${env.APP_URL}/${locale}/v/${videoPublicSlug}`
    : null;
  const listingAddress =
    listing?.addressPublicPart ?? listing?.addressFull ?? null;
  const waText =
    videoPublicUrl && listingAddress
      ? buildWhatsAppShareText({ address: listingAddress, url: videoPublicUrl })
      : videoPublicUrl
        ? buildWhatsAppShareText({ address: '', url: videoPublicUrl })
        : null;
  // UX-REVIEW-2026-05-23 M4 - same buyer-label resolution as the inbox
  // list. The H1 here was previously rendering raw `web:seed_buyer_*`
  // strings for web-contact-form threads with no captured name.
  const buyerLabel = formatBuyerLabel({
    buyerJid: conversation.buyerJid,
    buyerName: conversation.buyerName,
    webFallback: tInbox('webBuyer'),
    waFallback: tInbox('waBuyer'),
  });
  const modeCls = MODE_CLS[conversation.mode as ConversationMode] ?? MODE_CLS.auto;

  return (
    <section>
      {/* F1 — sticky conversation controls. The outer div uses bg-canvas/90 +
          backdrop-blur so message bubbles that scroll beneath don't bleed
          through. The negative horizontal margin + matching padding keeps the
          sticky bar flush with the edges of the <main> content column while
          covering the full width. z-10 keeps it above the bubble list. */}
      <div className="sticky top-0 z-10 -mx-6 px-6 pb-4 pt-3 md:-mx-10 md:px-10 bg-canvas/90 backdrop-blur-sm">
        <Link
          href={`/${locale}/app/inbox`}
          className="-my-2 inline-flex min-h-9 items-center font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-neutral-100"
        >
          ← {tInbox('title')}
        </Link>

      <header className="mt-5 flex flex-wrap items-end justify-between gap-4 border-b border-white/[0.06] pb-7">
        <div>
          <h1 className="font-display text-[24px] font-semibold leading-[1.05] tracking-tighter text-neutral-50 sm:text-[32px]">
            {buyerLabel}
          </h1>
          {listing && (
            <div className="mt-2 font-mono text-[11.5px] uppercase tracking-[0.14em] text-neutral-400">
              {listing.addressPublicPart ?? listing.addressFull ?? listing.slug}
            </div>
          )}
          {conversation.adReferral && (
            <div className="mt-2 inline-flex max-w-full items-center gap-2 rounded-full border border-sand-300/25 bg-sand-300/[0.06] px-3 py-1">
              <span className="font-mono text-[10px] uppercase tracking-[0.14em] text-sand-200">
                {tInbox('adOriginLabel')}
              </span>
              <span className="truncate text-[12px] text-neutral-300">
                {conversation.adReferral.headline ?? tInbox('adOriginUnnamed')}
              </span>
            </div>
          )}
        </div>

        <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
          <span
            className={
              'whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.16em] ' +
              (conversation.channel === 'web'
                ? 'border-sand-300/30 bg-sand-300/[0.05] text-sand-200'
                : 'border-white/10 bg-white/[0.02] text-neutral-400')
            }
          >
            {conversation.channel === 'telegram'
              ? 'Telegram'
              : tInbox(`channel.${conversation.channel === 'web' ? 'web' : 'whatsapp'}` as 'channel.web')}
          </span>
          <span
            className={
              'whitespace-nowrap rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.16em] ' +
              modeCls
            }
          >
            {tInbox(`mode.${conversation.mode}` as 'mode.auto')}
          </span>
          {conversation.isDemo && (
            <span className="whitespace-nowrap rounded-full border border-sand-300/30 bg-sand-300/[0.05] px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-sand-200">
              {tInbox('demoBadge')}
            </span>
          )}
          <ModeActions
            locale={locale}
            conversationId={conversation.id}
            mode={conversation.mode}
            labels={{
              pause: tInbox('actions.pause'),
              resume: tInbox('actions.resume'),
              takeover: tInbox('actions.takeover'),
              handback: tInbox('actions.handback'),
              help: tHelp('learnMore'),
            }}
          />
        </div>
      </header>
      </div>

      {/* Conversation + lead-context. The context panel renders ONCE — after
          the thread on mobile (flex column order) and as the right rail on lg+ via
          explicit grid placement. It used to be rendered twice (one copy
          CSS-hidden per breakpoint), doubling the DOM and the share buttons. */}
      <div className="mt-10 flex flex-col gap-6 lg:grid lg:grid-cols-[1fr_320px] lg:items-start lg:gap-8">
        {/* Context panel — below the thread on mobile (the conversation is
            what the agent opened the page for), right column on desktop */}
        <div className="order-2 lg:order-none lg:col-start-2 lg:row-start-1">
          <LeadContext
            locale={locale}
            listingId={listing?.id ?? null}
            listingSlug={listing?.slug ?? null}
            listingAddress={listingAddress}
            listingPriceCents={listing?.priceCents ?? null}
            listingCurrency={listing?.currency ?? null}
            listingStatus={listing?.status ?? null}
            thumbnailUrl={thumbnailUrl}
            videoPublicSlug={videoPublicSlug}
            buyerLabel={buyerLabel}
            buyerLocale={conversation.buyerLocale ?? null}
            buyerPhoneDigits={buyerPhoneDigits}
            videoPublicUrl={videoPublicUrl}
            waText={waText}
            labels={{
              listing: tInbox('context.listing'),
              buyer: tInbox('context.buyer'),
              noVideoYet: tLeads('noVideoYet'),
              shareCopy: tShare('copy'),
              shareCopied: tShare('copied'),
              shareWhatsapp: tShare('whatsapp'),
              statusLabels: {
                active: tListings('status.active'),
                pending: tListings('status.pending'),
                draft: tListings('status.draft'),
                held: tListings('status.held'),
                sold: tListings('status.sold'),
                rented: tListings('status.rented'),
              },
            }}
          />
        </div>

        {/* Conversation column */}
        <div className="order-1 min-w-0 lg:order-none lg:col-start-1 lg:row-start-1">
          {/* Pending / confirmed viewing requests surface above the thread so
              the agent can approve or decline without hunting for them. */}
          {detail.viewings.length > 0 && (
            <div className="mb-6 space-y-2">
              {detail.viewings.map((v) => (
                <ViewingCard
                  key={v.id}
                  viewing={{
                    id: v.id,
                    status: v.status,
                    startAt: v.startAt.toISOString(),
                    buyerName: v.buyerName,
                    outcome: v.outcome,
                  }}
                  timezone={agentTz}
                />
              ))}
            </div>
          )}
          {messages.length === 0 ? (
            <p className="mt-6 text-center text-[14px] text-neutral-400 lg:mt-0">
              {tInbox('noMessagesYet')}
            </p>
          ) : (
            <ol className="space-y-5">
              {hasEarlierMessages && (
                <li className="flex justify-center">
                  <Link
                    href={`/${locale}/app/inbox/${id}?msgs=${Math.min(
                      transcriptWindow + TRANSCRIPT_PAGE_SIZE,
                      TRANSCRIPT_MAX_WINDOW,
                    )}`}
                    className="rounded-full border border-white/[0.08] bg-white/[0.015] px-4 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-300 transition hover:border-white/20 hover:text-neutral-100"
                  >
                    {tInbox('loadEarlier')}
                  </Link>
                </li>
              )}
              {messages.map((m) => (
                <MessageRow
                  key={m.id}
                  message={m}
                  buyerLabel={buyerLabel}
                  locale={locale}
                  timeZone={agentTz}
                  labels={{
                    buyer: tInbox('who.buyer'),
                    reeltorAi: tInbox('who.reeltorAi', { brand }),
                    you: tInbox('who.you'),
                    escalated: tInbox('system.escalated', { brand }),
                    relayed: tInbox('system.relayed', { brand }),
                    mediaVoice: tInbox('media.voice'),
                    mediaPhoto: tInbox('media.photo'),
                    notDelivered: tInbox('status.notDelivered'),
                    sending: tInbox('status.sending'),
                    outsideWindow: tInbox('status.outsideWindow'),
                    needsTemplate: tInbox('status.needsTemplate'),
                    showNeedsTemplate: !reengageTemplateConfigured,
                  }}
                />
              ))}
            </ol>
          )}

          <div className="sticky bottom-[calc(60px+env(safe-area-inset-bottom))] z-10 mt-6 border-t border-white/[0.06] bg-canvas/95 pb-2 pt-3 backdrop-blur-sm lg:static lg:bottom-auto lg:border-0 lg:bg-transparent lg:pb-0 lg:backdrop-blur-none">
          <ComposeBar
            conversationId={conversation.id}
            isPaired={isPaired}
            isOptedOut={isOptedOut}
            channel={
              conversation.channel === 'web'
                ? 'web'
                : conversation.channel === 'telegram'
                  ? 'telegram'
                  : 'whatsapp'
            }
            locale={locale}
            labels={{
              placeholder: tInbox('compose.placeholder'),
              send: tInbox('compose.send'),
              sending: tInbox('compose.sending'),
              notPaired: tInbox('compose.notPaired'),
              notPairedLink: tInbox('compose.notPairedLink'),
              optedOut: tInbox('compose.optedOut'),
              readOnlyWeb: tInbox('compose.readOnlyWeb'),
              aiPausedToast: tInbox('compose.aiPausedToast'),
              sendFailed: tInbox('compose.sendFailed'),
              outsideWindow: tInbox('compose.outsideWindow'),
              needsTemplate: tInbox('compose.needsTemplate'),
              attach: tInbox('compose.attach'),
              record: tInbox('compose.record'),
              recording: tInbox('compose.recording'),
              stopRecording: tInbox('compose.stopRecording'),
              removeAttachment: tInbox('compose.removeAttachment'),
              uploadFailed: tInbox('compose.uploadFailed'),
              micDenied: tInbox('compose.micDenied'),
              voiceNote: tInbox('compose.voiceNote'),
              viewerReadOnly: tInbox('compose.viewerReadOnly'),
              webChatBanner: tInbox('compose.webChatBanner'),
              telegramBanner: tInbox('compose.telegramBanner'),
            }}
          />
          </div>
        </div>
      </div>
    </section>
  );
}

function ModeActions({
  locale,
  conversationId,
  mode,
  labels,
}: {
  locale: string;
  conversationId: string;
  mode: string;
  labels: { pause: string; resume: string; takeover: string; handback: string; help: string };
}) {
  const actions = actionsForMode(mode as Parameters<typeof actionsForMode>[0]);

  const setMode = (next: 'auto' | 'paused' | 'taken_over') =>
    setModeAction.bind(null, locale, conversationId, next);

  const ACTION_CONFIG = {
    pause: { action: setMode('paused'), label: labels.pause, primary: false },
    resume: { action: setMode('auto'), label: labels.resume, primary: false },
    takeover: { action: setMode('taken_over'), label: labels.takeover, primary: true },
    handback: { action: setMode('auto'), label: labels.handback, primary: false },
  } as const;

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {actions.map((a) => {
        const cfg = ACTION_CONFIG[a];
        return (
          <form key={a} action={cfg.action}>
            <ActionButton primary={cfg.primary}>{cfg.label}</ActionButton>
          </form>
        );
      })}
      <HelpLink
        locale={locale}
        slug='pause-ai-in-one-conversation'
        label={labels.help}
      />
    </div>
  );
}

function ActionButton({
  children,
  primary = false,
}: {
  children: React.ReactNode;
  primary?: boolean;
}) {
  return (
    <button
      type="submit"
      className={
        'inline-flex min-h-8 items-center rounded-full border px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.14em] transition active:scale-[0.98] ' +
        (primary
          ? 'border-sand-300/50 bg-sand-300/[0.10] text-sand-100 hover:bg-sand-300/[0.18]'
          : 'border-white/10 bg-transparent text-neutral-300 hover:bg-white/[0.04] hover:text-neutral-100')
      }
    >
      {children}
    </button>
  );
}

// F2b — narrowed media type for MessageRow rendering.
type MessageMedia = {
  kind?: string;
  mimeType?: string | null;
  r2Key?: string;
  transcript?: string;
} | null;

function MessageRow({
  message,
  buyerLabel,
  locale,
  timeZone,
  labels,
}: {
  message: {
    id: string;
    direction: string;
    bodyText: string | null;
    createdAt: Date;
    media?: Record<string, unknown> | null;
    aiMeta?: Record<string, unknown> | null;
  };
  buyerLabel: string;
  locale: string;
  timeZone: string;
  labels: {
    buyer: string;
    reeltorAi: string;
    you: string;
    escalated: string;
    relayed: string;
    mediaVoice: string;
    mediaPhoto: string;
    notDelivered: string;
    sending: string;
    outsideWindow: string;
    needsTemplate: string;
    showNeedsTemplate: boolean;
  };
}) {
  const time = fmtTime(locale, timeZone, message.createdAt);

  // Command-channel events render as inline system annotations
  if (message.direction === 'escalation_out') {
    // The runner stores the full command-channel prompt as bodyText (internal
    // tokens, "[#POQ]", a deep link). Surface only the buyer's quoted ask so
    // the agent reads "Realtor pinged you — '<question>'", not raw plumbing.
    const ask = message.bodyText ? extractEscalationAsk(message.bodyText) : '';
    // A3: voice-note escalations carry the raw "Audio attached (...)" blob as
    // the ask. Render a clean voice chip instead of quoting the leaky string.
    const askIsVoice = isVoicePlaceholderBody(ask);
    return (
      <SystemRow time={time}>
        <span className="font-medium text-sand-200">{labels.escalated}</span>
        {ask && (
          <span className="ml-2 text-neutral-400">
            {askIsVoice ? (
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.18em]">
                <Microphone size={13} aria-hidden="true" />
                {labels.mediaVoice}
              </span>
            ) : (
              <>{'\u201C'}{ask}{'\u201D'}</>
            )}
          </span>
        )}
      </SystemRow>
    );
  }
  if (message.direction === 'agent_reply_in') {
    return (
      <SystemRow time={time}>
        <span className="font-medium text-neutral-300">{labels.relayed}</span>
        {message.bodyText && (
          <span className="ml-2 text-neutral-400">{'\u201C'}{message.bodyText}{'\u201D'}</span>
        )}
      </SystemRow>
    );
  }
  if (message.direction === 'system') {
    return (
      <SystemRow time={time}>
        <span className="italic text-neutral-400">{message.bodyText}</span>
      </SystemRow>
    );
  }

  // Split outbound messages by true author using the messageAuthor classifier.
  // AI-generated outbound: aiMeta.source='ai_assist' → 'ai' (sand accent).
  // Human-agent outbound: aiMeta=null → 'agent' (neutral accent, "You" label).
  // Inbound: direction='in' → 'buyer' (left side).
  const author = messageAuthor(message);
  const isBuyer = author === 'buyer';
  const isAgent = author === 'agent';
  // Runner stamps aiMeta.delivery / errorCode when Kapso rejects (or while
  // the outbox is still settling). OutsideWindow is distinct from a generic
  // transport failure so agents do not retry free-form outside the 24h window.
  const deliveryStatus = isBuyer
    ? 'ok'
    : outboundDeliveryStatus(
        (message.aiMeta as Record<string, unknown> | null) ?? null,
      );

  // Author label and bubble accent differ between AI and human-agent outbound.
  const outboundLabel = isAgent ? labels.you : labels.reeltorAi;
  // Agent bubbles use a subtle neutral ring to visually distinguish from AI sand.
  const outboundBubbleCls = isAgent
    ? 'rounded-tr-[6px] bg-white/[0.04] text-neutral-100 ring-1 ring-white/15'
    : 'rounded-tr-[6px] bg-sand-300/[0.08] text-neutral-50 ring-1 ring-sand-300/25';
  const outboundLabelCls = isAgent ? 'text-neutral-400' : 'text-sand-200';

  // F2b — narrow media to the persisted shape for safe rendering.
  const media = message.media as MessageMedia;
  const mediaUrl = `/api/whatsapp/media/${message.id}`;
  // Prefer AI-extracted transcript over the synthetic "[audio message]" body.
  const transcript =
    media?.transcript ??
    ((message.aiMeta as { transcript?: string } | null)?.transcript ?? null);
  // Suppress body text for audio messages when it's the synthetic placeholder
  // ("[audio message]" / "[audio]") or the full Kapso content string
  // "Audio attached (...) [Size: ... | Type: ...] URL: https://app.kapso.ai/..."
  // — neither adds user value once the <audio> player is shown.
  const isAudioPlaceholder =
    media?.kind === 'audio' &&
    (message.bodyText == null ||
      /^\[audio( message)?\]$/i.test(message.bodyText.trim()) ||
      /^Audio attached/i.test(message.bodyText.trim()));

  const deliveryChip =
    deliveryStatus === 'outside_window' ? (
      <>
        <span className="mx-2 text-neutral-700">·</span>
        <span className="text-rose-300">⚠ {labels.outsideWindow}</span>
        {labels.showNeedsTemplate && (
          <>
            <span className="mx-2 text-neutral-700">·</span>
            <span className="text-amber-200/90">{labels.needsTemplate}</span>
          </>
        )}
      </>
    ) : deliveryStatus === 'failed' ? (
      <>
        <span className="mx-2 text-neutral-700">·</span>
        <span className="text-rose-300">⚠ {labels.notDelivered}</span>
      </>
    ) : deliveryStatus === 'pending' ? (
      <>
        <span className="mx-2 text-neutral-700">·</span>
        <span className="text-neutral-400">{labels.sending}</span>
      </>
    ) : null;

  return (
    <li
      className={
        'grid items-end gap-3 ' +
        (isBuyer ? 'grid-cols-[auto_1fr]' : 'grid-cols-[1fr_auto]')
      }
    >
      {!isBuyer && <span />}
      <div className={isBuyer ? '' : 'justify-self-end'}>
        <div
          className={
            'font-mono text-[10.5px] uppercase tracking-[0.18em] ' +
            (isBuyer ? 'text-neutral-400' : outboundLabelCls)
          }
        >
          <span>{isBuyer ? buyerLabel : outboundLabel}</span>
          <span className="mx-2 text-neutral-700">·</span>
          <span className="text-neutral-400">{time}</span>
          {deliveryChip}
        </div>
        <div
          className={
            'mt-1.5 max-w-[58ch] rounded-[18px] px-4 py-3 text-[14.5px] leading-relaxed ' +
            (isBuyer
              ? 'rounded-tl-[6px] bg-surface text-neutral-100 glass-edge'
              : outboundBubbleCls)
          }
        >
          {media?.kind === 'audio' ? (
            <>
              <p className="mb-2 font-mono text-[10px] uppercase tracking-[0.18em] text-neutral-400">
                {labels.mediaVoice}
              </p>
              <AudioMessage src={mediaUrl} transcript={transcript} />
              {!isAudioPlaceholder && message.bodyText && (
                <p className="mt-1 whitespace-pre-line">{message.bodyText}</p>
              )}
            </>
          ) : media?.kind === 'image' ? (
            <>
              <a href={mediaUrl} target="_blank" rel="noopener noreferrer">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={mediaUrl}
                  alt={labels.mediaPhoto}
                  loading="lazy"
                  className="max-h-[240px] w-auto rounded-[10px] object-cover"
                />
              </a>
              {message.bodyText && (
                <p className="mt-2 whitespace-pre-line">{message.bodyText}</p>
              )}
            </>
          ) : isVoicePlaceholderBody(message.bodyText) ? (
            // Voice message whose playable media couldn't be resolved (old row
            // or failed media fetch). Show a clean chip, never the raw
            // "Audio attached (...) [Size…|Type…]" debug string.
            <span className="inline-flex items-center gap-1.5 font-mono text-[10px] uppercase tracking-[0.18em] text-neutral-400">
              <Microphone size={13} aria-hidden="true" />
              {labels.mediaVoice}
            </span>
          ) : (
            <span className="whitespace-pre-line">{message.bodyText ?? ''}</span>
          )}
        </div>
      </div>
      {isBuyer && <span />}
    </li>
  );
}

function SystemRow({
  time,
  children,
}: {
  time: string;
  children: React.ReactNode;
}) {
  return (
    <li className="flex items-baseline gap-3 pl-4">
      <span className="font-mono text-[10px] uppercase tracking-[0.16em] text-neutral-400">
        {time}
      </span>
      <span className="text-[12.5px] text-neutral-400">{children}</span>
    </li>
  );
}
