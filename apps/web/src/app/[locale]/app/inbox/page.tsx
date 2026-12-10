import Link from 'next/link';
import { cookies } from 'next/headers';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { messageAuthor } from '@/lib/message-author';
import { escalationPreviewText } from '@/lib/inbox-format';
import { inboxRowStyle } from '@/lib/inbox-row-style';
import {
  getConversationModeCounts,
  INBOX_MAX_OFFSET,
  INBOX_PAGE_SIZE,
  listConversationsPageForAgent,
  maybeSeedDemoThreadFailureSoft,
} from '@/lib/threads';
import { getInstanceConfig } from '@/lib/instance-config';

type ModeFilter =
  | 'all'
  | 'needs_agent'
  | 'auto'
  | 'taken_over'
  | 'paused'
  | 'opted_out';
type RawModeFilter = ModeFilter | 'escalated' | 'awaiting_agent';
const VALID_MODES: ModeFilter[] = [
  'all',
  'needs_agent',
  'auto',
  'taken_over',
  'paused',
  'opted_out',
];
const LEGACY_NEEDS_AGENT_MODES = ['escalated', 'awaiting_agent'] as const;
const VALID_RAW_MODES: RawModeFilter[] = [
  ...VALID_MODES,
  ...LEGACY_NEEDS_AGENT_MODES,
];
import { clearDemoThreadAction, pauseAllAction, resumeAllAction } from './_actions';
import { demoClearedCookieKey } from './_demo-cookie';
import { PauseAllButton } from './_components/pause-all-button';
import { ClearDemoButton } from './_components/clear-demo-button';
import { FilterOverflow } from './_components/filter-overflow';
import { getAgentProfileCached as getAgentProfileByUserId } from '@/lib/cached-profile';
import { publicProfileUrlAbsolute } from '@/lib/public-url';
import { CopyLink } from '../settings/_components/copy-link';
import { formatBuyerLabel } from '@/lib/lead-temperature';
import { APP_EYEBROW } from '@/components/app-chrome';
import { getPairedWorkPhone } from '@/lib/paired-work-phone';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('inbox') };
}


const RELATIVE_TIME_FORMATTERS: Record<string, Intl.RelativeTimeFormat> = {};
function fmtRelativeTime(locale: string, ms: number): string {
  const fmt =
    RELATIVE_TIME_FORMATTERS[locale] ??
    (RELATIVE_TIME_FORMATTERS[locale] = new Intl.RelativeTimeFormat(locale, {
      style: 'short',
    }));
  const minutes = Math.round(ms / 60_000);
  if (Math.abs(minutes) < 60) return fmt.format(minutes, 'minute');
  const hours = Math.round(minutes / 60);
  if (Math.abs(hours) < 24) return fmt.format(hours, 'hour');
  const days = Math.round(hours / 24);
  return fmt.format(days, 'day');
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

function initialsFor(name: string): string {
  const parts = name
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p.replace(/[^\p{L}]/gu, ''))
    .filter(Boolean);
  if (parts.length === 0) return '·';
  if (parts.length === 1) return parts[0]!.slice(0, 2).toUpperCase();
  return (parts[0]![0]! + parts[parts.length - 1]![0]!).toUpperCase();
}

// Tags the preview by true author so an agent can scan whether the last
// message was theirs, Realtor AI's, or the buyer's without opening each thread.
// Exported for unit testing the escalation-sanitization branch in isolation.
export function previewLine(
  c: {
    lastMessagePreview: string | null;
    lastMessageDirection: string | null;
    lastMessageAiMeta: Record<string, unknown> | null;
  },
  t: (key: string, values?: Record<string, string | number>) => string,
  brand = 'Realtor',
): string {
  const body = (c.lastMessagePreview ?? '').replace(/\s+/g, ' ').trim();
  if (!body) return t('empty');
  const dir = c.lastMessageDirection;
  if (!dir) return body;

  const author = messageAuthor({ direction: dir, aiMeta: c.lastMessageAiMeta });
  if (author === 'buyer') return body;
  if (author === 'ai') return `${t('who.reeltorAi', { brand })}: ${body}`;
  if (author === 'agent') return `${t('who.you')}: ${body}`;
  if (author === 'agent_reply') return `${t('who.you')}: ${body}`;
  if (author === 'escalation') {
    // The runner stores the full command-channel prompt as bodyText (the
    // "[Realtor · …] … asked:" header, the buyer's quoted ask, an internal
    // "[#token]", and a deep link). The detail view sanitizes this via
    // escalationPreviewText; mirror it here so the Escalated-filter rows the
    // agent scans first surface only the quoted ask — never raw plumbing.
    // Pass the RAW preview (not the whitespace-collapsed `body`) so the
    // extraction regex matches exactly like the detail view.
    return `· ${escalationPreviewText(c.lastMessagePreview, t('media.voice'))}`;
  }
  // system
  return `· ${body}`;
}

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

export default async function InboxPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{ mode?: string; q?: string; page?: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const sp = await searchParams;
  const rawMode = sp.mode as RawModeFilter | undefined;
  const mode: ModeFilter =
    rawMode && VALID_RAW_MODES.includes(rawMode)
      ? LEGACY_NEEDS_AGENT_MODES.includes(rawMode as (typeof LEGACY_NEEDS_AGENT_MODES)[number])
        ? 'needs_agent'
        : (rawMode as ModeFilter)
      : 'all';
  const q = sp.q?.trim() ?? '';
  const pageNum = Math.min(
    Math.max(1, Number.parseInt(sp.page ?? '1', 10) || 1),
    Math.floor(INBOX_MAX_OFFSET / INBOX_PAGE_SIZE) + 1,
  );
  const [t, tCommon, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'inbox' }),
    getTranslations({ locale, namespace: 'common' }),
    getInstanceConfig().catch(() => null),
  ]);
  const brand = instance?.productName || 'Realtor';
  const user = await ensureUser();
  // Guard: only seed the demo thread if the user has NOT explicitly cleared it.
  // clearDemoThreadAction sets a 1-year cookie; reading it here prevents the
  // seed-on-load from undoing a deliberate clear (reviewer fix: Important).
  const cookieStore = await cookies();
  if (!cookieStore.has(demoClearedCookieKey(user.id))) {
    await maybeSeedDemoThreadFailureSoft(user.id, locale);
  }
  const [page, modeCounts, profile, workPhone] = await Promise.all([
    listConversationsPageForAgent(user.id, {
      mode: mode === 'all' ? undefined : mode,
      q,
      offset: (pageNum - 1) * INBOX_PAGE_SIZE,
    }),
    getConversationModeCounts(user.id),
    getAgentProfileByUserId(user.id),
    getPairedWorkPhone(user.id),
  ]);
  const rows = page.items;
  const firstIndex = (pageNum - 1) * INBOX_PAGE_SIZE + 1;
  const lastIndex = firstIndex + rows.length - 1;
  const counts = { paused: modeCounts.paused, auto: modeCounts.auto };
  const hasDemo = rows.some((r) => r.isDemo);
  const clearDemo = clearDemoThreadAction.bind(null, locale);

  // The bulk toggle is meaningful when the agent has any conversation
  // currently in auto OR paused. If everything is taken-over / escalated
  // there's nothing to pause and hiding the control keeps the header tidy.
  const hasPausableState = counts.auto > 0 || counts.paused > 0;
  const allPaused = counts.auto === 0 && counts.paused > 0;
  const pauseAll = pauseAllAction.bind(null, locale);
  const resumeAll = resumeAllAction.bind(null, locale);

  // Build the chip hrefs so the active mode is preserved on search and
  // vice-versa. Empty `q` drops the param entirely. Filter changes return to
  // page 1 (page is intentionally not carried).
  const buildHref = (next: ModeFilter): string => {
    const params = new URLSearchParams();
    if (next !== 'all') params.set('mode', next);
    if (q) params.set('q', q);
    const qs = params.toString();
    return `/${locale}/app/inbox${qs ? `?${qs}` : ''}`;
  };

  const pageHref = (next: number): string => {
    const params = new URLSearchParams();
    if (mode !== 'all') params.set('mode', mode);
    if (q) params.set('q', q);
    if (next > 1) params.set('page', String(next));
    const qs = params.toString();
    return `/${locale}/app/inbox${qs ? `?${qs}` : ''}`;
  };

  // Keep the everyday filters in the default row; tuck the rarely-touched
  // states (taken-over / paused / opted-out) behind a "More filters" toggle so
  // the row of mostly-zero chips stops being visual noise.
  const PRIMARY_MODES: ModeFilter[] = [
    'all',
    'needs_agent',
    'auto',
  ];
  const SECONDARY_MODES: ModeFilter[] = ['taken_over', 'paused', 'opted_out'];
  const secondaryActive = SECONDARY_MODES.includes(mode);

  const renderChip = (m: ModeFilter) => {
    const active = m === mode;
    const labelKey =
      m === 'all'
        ? ('filterAll' as const)
        : (`filterMode.${m}` as 'filterMode.awaiting_agent');
    const countFor = m === 'all' ? modeCounts.all : modeCounts[m];
    const isAttention = m === 'needs_agent';
    // Muted neutral for opted_out chip
    const isMuted = m === 'opted_out';
    const chipCls = active
      ? isMuted
        ? 'border-white/15 bg-white/[0.04] text-neutral-400'
        : 'border-sand-300/55 bg-sand-300/[0.12] text-sand-50'
      : isAttention
        ? 'border-sand-300/30 bg-sand-300/[0.04] text-sand-200/70 hover:border-sand-300/50 hover:text-sand-100'
        : isMuted
          ? 'border-white/[0.06] bg-white/[0.01] text-neutral-500 hover:border-white/15 hover:text-neutral-400'
          : 'border-white/[0.08] bg-white/[0.015] text-neutral-300 hover:border-white/20 hover:text-neutral-100';
    // Hide zero counts so the row reads cleanly; always show "all" and the
    // active chip's count.
    const showCount = countFor > 0 || m === 'all' || active;
    return (
      <Link
        key={m}
        href={buildHref(m)}
        scroll={false}
        className={
          'inline-flex min-h-8 items-center gap-1.5 rounded-full border px-3 py-1 font-mono text-[10.5px] uppercase tracking-[0.16em] transition ' +
          chipCls
        }
      >
        <span>{t(labelKey)}</span>
        {showCount && (
          <span
            className={
              'tabular-nums ' +
              (active
                ? isMuted
                  ? 'text-neutral-400/70'
                  : 'text-sand-100/80'
                : 'text-neutral-500')
            }
          >
            {countFor}
          </span>
        )}
      </Link>
    );
  };

  return (
    <section>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
            {t('title')}
          </h1>
          {rows.length > 0 && (
            <p className={`mt-2 ${APP_EYEBROW} text-neutral-400`}>
              {pageNum === 1 && !page.hasMore
                ? t('count', { count: rows.length })
                : t('pageRange', { from: firstIndex, to: lastIndex })}
            </p>
          )}
          {hasDemo && (
            <div className="mt-2">
              <ClearDemoButton
                action={clearDemo}
                label={t('clearDemo')}
                confirmLabel={t('clearDemoConfirm')}
                confirmActionLabel={tCommon('confirm')}
                cancelLabel={tCommon('cancel')}
              />
            </div>
          )}
        </div>
        {hasPausableState && (
          <PauseAllButton
            action={allPaused ? resumeAll : pauseAll}
            allPaused={allPaused}
            count={allPaused ? counts.paused : counts.auto}
            labels={{
              pauseAll: t('pauseAll', { brand }),
              resumeAll: t('resumeAll', { brand }),
              pauseAllHint: t('pauseAllHint'),
              resumeAllHint: t('resumeAllHint'),
              pauseAllConfirm: t('pauseAllConfirm', { brand }),
              resumeAllConfirm: t('resumeAllConfirm', { brand }),
              confirm: t('confirm'),
              cancel: t('cancel'),
            }}
            className={
              'inline-flex min-h-9 items-center gap-2 rounded-full border px-3.5 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] transition ' +
              (allPaused
                ? 'border-sand-300/40 bg-sand-300/[0.08] text-sand-100 hover:bg-sand-300/[0.14]'
                : 'border-white/15 bg-white/[0.02] text-neutral-200 hover:border-white/25 hover:bg-white/[0.04]')
            }
          />
        )}
      </header>

      {/* Search + filters — only shown when the agent has any conversations at
          all; the empty state pitches a clean onboarding flow without UI
          noise. Search is now its own prominent row (no longer squeezed next
          to the chips, where its placeholder was getting truncated), and the
          rarely-used filters collapse behind "More filters". */}
      {(modeCounts.all > 0 || q || mode !== 'all') && (
        <div className="mt-7 space-y-4">
          <form method="get" className="relative w-full sm:max-w-md">
            {mode !== 'all' && (
              <input type="hidden" name="mode" value={mode} />
            )}
            <svg
              viewBox="0 0 24 24"
              aria-hidden="true"
              className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-neutral-500"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <circle cx="11" cy="11" r="7" />
              <path d="M21 21l-4.3-4.3" />
            </svg>
            <input
              type="search"
              name="q"
              defaultValue={q}
              aria-label={t('searchLabel')}
              placeholder={t('searchPlaceholder')}
              className="w-full rounded-full border border-white/10 bg-white/[0.02] py-2.5 pl-10 pr-4 text-[14px] text-neutral-100 outline-none transition focus:border-sand-300/60 focus:bg-white/[0.04]"
            />
          </form>
          <nav
            aria-label={t('filterAria')}
            className="flex flex-wrap items-center gap-1.5"
          >
            {PRIMARY_MODES.map(renderChip)}
            <FilterOverflow
              label={t('moreFilters')}
              defaultOpen={secondaryActive}
            >
              {SECONDARY_MODES.map(renderChip)}
            </FilterOverflow>
          </nav>
        </div>
      )}

      {rows.length === 0 && q === '' && mode === 'all' ? (
        /* EMPTY-1: replace the bare paragraph + skeleton placeholders with
           a meaningful empty state — guides new agents through the path
           that produces their first conversation. */
        <div className="mt-12 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-8 md:p-10">
          <p className="font-display text-[22px] leading-[1.25] text-neutral-50 md:text-[26px]">
            {t('emptyHeadline')}
          </p>
          <p className="mt-4 max-w-[56ch] text-[14.5px] leading-relaxed text-neutral-400">
            {t('emptyBody')}
          </p>
          <ol className="mt-7 space-y-3 text-[13.5px] text-neutral-300">
            <li className="flex gap-3">
              <span className="mt-0.5 font-mono text-[11px] text-sand-200/80">
                01
              </span>
              <span>{t('emptyStep1')}</span>
            </li>
            <li className="flex gap-3">
              <span className="mt-0.5 font-mono text-[11px] text-sand-200/80">
                02
              </span>
              <span>{t('emptyStep2')}</span>
            </li>
            <li className="flex gap-3">
              <span className="mt-0.5 font-mono text-[11px] text-sand-200/80">
                03
              </span>
              <span>{t('emptyStep3')}</span>
            </li>
          </ol>
          {profile?.slug && (
            <div className="mt-7 inline-flex items-center gap-2 rounded-full border border-sand-300/30 bg-sand-300/[0.06] px-4 py-2 font-mono text-[12px] text-sand-100">
              <span className="text-sand-200/70">/u/{profile.slug}</span>
              <CopyLink
                value={publicProfileUrlAbsolute(profile.slug)}
                copyLabel={t('copyShareLink')}
                copiedLabel={t('copyShareLinkCopied')}
              />
            </div>
          )}
          {workPhone && (
            <div
              data-testid="inbox-work-number"
              className="mt-3 inline-flex items-center gap-2 rounded-full border border-sand-300/30 bg-sand-300/[0.06] px-4 py-2 font-mono text-[12px] text-sand-100"
            >
              <span className="text-sand-200/70">{t('emptyWorkNumberLabel')}</span>
              <span>{workPhone}</span>
              <CopyLink
                value={workPhone}
                copyLabel={t('copyShareLink')}
                copiedLabel={t('copyShareLinkCopied')}
              />
            </div>
          )}
          <div className="mt-7 flex flex-wrap gap-2">
            <Link
              href={`/${locale}/app/whatsapp`}
              className="inline-flex min-h-11 items-center rounded-full bg-sand-200 px-4 py-2 text-[13px] font-medium text-neutral-950 transition hover:bg-sand-100"
            >
              {workPhone ? t('emptyCtaWhatsappConnected') : t('emptyCtaWhatsapp')}
            </Link>
            <Link
              href={`/${locale}/app/listings/new`}
              className="inline-flex min-h-11 items-center rounded-full border border-white/15 px-4 py-2 text-[13px] font-medium text-neutral-100 transition hover:border-white/25"
            >
              {t('emptyCtaListing')}
            </Link>
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className="mt-12 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-8 text-[14px] text-neutral-300">
          {q
            ? t('filterNoSearchResults', { q })
            : t(`filterNoModeResults.${mode}` as 'filterNoModeResults.awaiting_agent')}
          {(q || mode !== 'all') && (
            <Link
              href={`/${locale}/app/inbox`}
              className="ml-2 font-mono text-[11px] uppercase tracking-[0.16em] text-sand-200 hover:text-sand-100"
            >
              {t('filterClear')}
            </Link>
          )}
        </div>
      ) : (
        <>
        <ul className="mt-10 divide-y divide-white/[0.05] border-y border-white/[0.05]">
          {rows.map((c) => {
            // UX-REVIEW-2026-05-23 M4 — prefer the captured buyer name,
            // then a formatted phone, then "Web visitor" for `web:`
            // contact-form rows that never collected a name. The old
            // fallback (`buyerJid.split('@')[0]`) leaked raw seed IDs
            // like `web:seed_buyer_priya` to the UI.
            const buyerLabel = formatBuyerLabel({
              buyerJid: c.buyerJid,
              buyerName: c.buyerName,
              webFallback: t('webBuyer'),
              waFallback: t('waBuyer'),
            });
            const lastMessageDelta = c.lastMessageAt.getTime() - Date.now();
            const modeCls =
              MODE_CLS[c.mode as ConversationMode] ?? MODE_CLS.auto;
            const rowStyle = inboxRowStyle(c.unread);
            return (
              <li key={c.id}>
                <Link
                  href={`/${locale}/app/inbox/${c.id}`}
                  data-unread={c.unread ? 'true' : 'false'}
                  className="grid grid-cols-[44px_minmax(0,1fr)] items-start gap-x-3 gap-y-2 py-4 transition hover:bg-white/[0.015] sm:grid-cols-[44px_1fr_auto] sm:items-center sm:gap-4"
                >
                  <span className="relative">
                    <span
                      aria-hidden="true"
                      className="grid h-10 w-10 place-items-center rounded-full border border-sand-300/30 bg-sand-300/[0.06] font-display text-[14px] font-semibold tracking-tight text-sand-100"
                    >
                      {initialsFor(buyerLabel)}
                    </span>
                    {rowStyle.showMarker && (
                      <>
                        <span
                          aria-hidden="true"
                          className="absolute -right-0.5 -top-0.5 block h-2.5 w-2.5 rounded-full border border-canvas bg-sand-200"
                        />
                        <span className="sr-only">{t('unreadMarker')}</span>
                      </>
                    )}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between sm:gap-3">
                      <span className="flex min-w-0 items-center gap-2">
                        <span
                          className={
                            'shrink-0 rounded-full border px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.14em] ' +
                            (c.channel === 'web'
                              ? 'border-sand-300/30 bg-sand-300/[0.05] text-sand-200'
                              : 'border-white/10 bg-white/[0.02] text-neutral-400')
                          }
                        >
                          {t(`channel.${c.channel === 'web' ? 'web' : 'whatsapp'}` as 'channel.web')}
                        </span>
                        <span className={rowStyle.name}>{buyerLabel}</span>
                        {c.aiCreditCount > 0 && (
                          <span className="shrink-0 rounded-full border border-sand-300/30 bg-sand-300/[0.06] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.14em] text-sand-100">
                            {t('aiReplies', { count: c.aiCreditCount })}
                          </span>
                        )}
                        {c.isDemo && (
                          <span className="shrink-0 rounded-full border border-sand-300/30 bg-sand-300/[0.05] px-2 py-0.5 font-mono text-[9.5px] uppercase tracking-[0.14em] text-sand-200">
                            {t('demoBadge')}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 font-mono text-[10.5px] uppercase tracking-[0.14em] text-neutral-400">
                        {fmtRelativeTime(locale, lastMessageDelta)}
                      </span>
                    </div>
                    <div className="mt-1.5 space-y-1 sm:flex sm:items-baseline sm:justify-between sm:gap-3 sm:space-y-0">
                      <span className={rowStyle.preview}>
                        {previewLine(c, t)}
                      </span>
                      {c.listingTitle && (
                        <span className="block truncate font-mono text-[10.5px] uppercase tracking-[0.14em] text-neutral-400 sm:shrink-0">
                          {c.listingTitle}
                        </span>
                      )}
                    </div>
                  </div>
                  <span
                    className={
                      'col-start-2 row-start-2 mt-0.5 justify-self-start rounded-full border px-2.5 py-0.5 font-mono text-[10.5px] uppercase tracking-[0.16em] sm:col-start-3 sm:row-start-1 sm:mt-0 sm:self-center ' +
                      modeCls
                    }
                  >
                    {t(`mode.${c.mode}` as 'mode.auto')}
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
          {(page.hasMore || pageNum > 1) && (
            <nav
              aria-label={t('filterAria')}
              className="mt-6 flex items-center justify-between gap-3"
            >
              {pageNum > 1 ? (
                <Link
                  href={pageHref(pageNum - 1)}
                  className="rounded-full border border-white/[0.08] bg-white/[0.015] px-4 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-neutral-300 transition hover:border-white/20 hover:text-neutral-100"
                >
                  {t('previousPage')}
                </Link>
              ) : (
                <span />
              )}
              {page.hasMore && (
                <Link
                  href={pageHref(pageNum + 1)}
                  className="rounded-full border border-sand-300/40 bg-sand-300/[0.08] px-4 py-1.5 font-mono text-[10.5px] uppercase tracking-[0.16em] text-sand-100 transition hover:bg-sand-300/[0.14]"
                >
                  {t('loadMore')}
                </Link>
              )}
            </nav>
          )}
        </>
      )}
    </section>
  );
}
