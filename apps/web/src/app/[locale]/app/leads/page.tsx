import Link from 'next/link';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { Circle, Flame, House, Phone } from '@phosphor-icons/react/dist/ssr';
import { LEAD_STAGES, type LeadStage } from '@reeltor/db';
import { getMarketProfile } from '@reeltor/listings';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import {
  countLeads,
  queryLeads,
  getLeadEnrichments,
  type LeadFilters,
  type LeadSort,
  type LeadCursor,
} from '@/lib/leads';
import {
  parseCursorStack,
  popCursor,
  pushCursor,
  serializeCursorStack,
} from '@/lib/leads-pagination';
import { isUuid } from '@/lib/uuid';
import { getAgentProfileCached as getAgentProfileByUserId } from '@/lib/cached-profile';
import { publicProfileUrlAbsolute } from '@/lib/public-url';
import { CopyLink } from '../settings/_components/copy-link';
import { formatPrice } from '@/lib/format-price';
import {
  formatBuyerLabel,
  leadTemperature,
  timeAgo,
} from '@/lib/lead-temperature';
import { extractEscalationAsk } from '@/lib/inbox-format';
import { messageAuthor, leadPreviewPrefix } from '@/lib/message-author';
import { localizePrefValue } from '@/lib/lead-pref-labels';
import { FilterChipBar } from './_components/filter-chip-bar';
import { MobileCollapsible } from '../_components/mobile-collapsible';
import { StatusBadge } from '@/app/[locale]/_components/status-badge';
import {
  APP_BTN_SECONDARY,
  APP_CARD,
  APP_EYEBROW,
  APP_INPUT,
} from '@/components/app-chrome';
import { getInstanceConfig } from '@/lib/instance-config';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('leads') };
}


// Stoplight scale, with sand reserved exclusively for CTAs. Rendered via
// the shared StatusBadge tone axis (E5): hot=danger(rose),
// warm=progress(amber), cold=neutral. Explicit glyphs keep the pills
// legible for color-blind users.
const TEMPERATURE_TONE = { hot: 'danger', warm: 'progress', cold: 'neutral' } as const;
const TEMPERATURE_ICON = {
  hot: <Flame size={11} weight="fill" aria-hidden="true" />,
  warm: <Circle size={8} weight="fill" aria-hidden="true" />,
  cold: <Circle size={8} weight="regular" aria-hidden="true" />,
} as const;

export default async function LeadsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    q?: string;
    state?: string;
    stage?: string;
    temp?: string;
    hasBudget?: string;
    beds?: string;
    dormant?: string;
    sort?: string;
    cursor?: string;
    stack?: string;
  }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const sp = await searchParams;
  const q = sp.q ?? '';
  const [t, tCommon, tListings, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'leads' }),
    getTranslations({ locale, namespace: 'common' }),
    getTranslations({ locale, namespace: 'listings' }),
    getInstanceConfig().catch(() => null),
  ]);
  const brand = instance?.productName || 'Realtor';
  const whatsappEnabled =
    instance != null && instance.capabilities.messaging.whatsapp !== 'disabled';
  const emptySteps = whatsappEnabled
    ? (['emptyStep1', 'emptyStep2', 'emptyStep3'] as const)
    : (['emptyStep2', 'emptyStep3'] as const);
  const user = await ensureUser();

  const filters: LeadFilters = {};
  if (sp.state === 'soft' || sp.state === 'qualified') filters.state = sp.state;
  if (sp.stage && (LEAD_STAGES as readonly string[]).includes(sp.stage)) {
    filters.stage = sp.stage as LeadStage;
  }
  if (sp.temp === 'hot' || sp.temp === 'warm' || sp.temp === 'cold') filters.temperature = sp.temp;
  if (sp.hasBudget === '1') filters.hasBudget = true;
  if (sp.beds && /^\d+$/.test(sp.beds)) filters.beds = parseInt(sp.beds, 10);
  if (sp.dormant === '1') filters.dormant = true;
  const sort: LeadSort = sp.sort === 'budget' ? 'budget' : 'recency';

  let cursor: LeadCursor | null = null;
  if (sp.cursor) {
    try {
      const parsed = JSON.parse(Buffer.from(sp.cursor, 'base64url').toString('utf8'));
      // Both halves are cast in SQL, so a hand-edited cursor must be dropped here.
      if (
        parsed &&
        typeof parsed.value === 'string' &&
        typeof parsed.id === 'string' &&
        isUuid(parsed.id) &&
        (sort === 'budget'
          ? /^(\d+(\.\d+)?)?$/.test(parsed.value)
          : /^\d{4}-\d{2}-\d{2}T/.test(parsed.value) &&
            !Number.isNaN(Date.parse(parsed.value)))
      ) {
        cursor = { value: parsed.value, id: parsed.id };
      }
    } catch {
      cursor = null;
    }
  }
  const cursorStack = parseCursorStack(sp.stack);

  const isFiltered = !!(
    q ||
    filters.state ||
    filters.stage ||
    filters.temperature ||
    filters.hasBudget ||
    filters.dormant ||
    typeof filters.beds === 'number'
  );
  // Chips only — the search box lives outside the collapsible toolbar.
  const activeFilterCount = [
    filters.state,
    filters.stage,
    filters.temperature,
    filters.hasBudget,
    filters.dormant,
  ].filter(Boolean).length;

  // Workspace currency drives the budget sort: a non-USD tenant ranks its
  // native-currency leads by budgetNativeMax instead of dropping them to the
  // NULL tier (FIX 4). The market lives on the agent profile; the lookup is
  // request-cached so reading it before the query adds no extra round-trip.
  // Profile (for workspace currency) and total lead count are independent of
  // the filtered page query — fetch them in parallel, then query + enrich.
  const [profile, totalLeads] = await Promise.all([
    getAgentProfileByUserId(user.id),
    countLeads(user.id),
  ]);
  const workspaceCurrency = getMarketProfile(profile?.market ?? null).defaultCurrency;
  const page = await queryLeads(user.id, { q, filters, sort, cursor, workspaceCurrency });
  const rows = page.rows;
  const enrichments = await getLeadEnrichments(user.id, rows);

  const nextCursorParam = page.nextCursor
    ? Buffer.from(JSON.stringify(page.nextCursor), 'utf8').toString('base64url')
    : null;

  const baseParams = () => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (filters.state) params.set('state', filters.state);
    if (filters.stage) params.set('stage', filters.stage);
    if (filters.temperature) params.set('temp', filters.temperature);
    if (filters.hasBudget) params.set('hasBudget', '1');
    if (filters.dormant) params.set('dormant', '1');
    if (typeof filters.beds === 'number') params.set('beds', String(filters.beds));
    if (sort === 'budget') params.set('sort', 'budget');
    return params;
  };

  const stageLabels = Object.fromEntries(
    LEAD_STAGES.map((s) => [s, t(`stage.${s}` as 'stage.new')]),
  ) as Record<LeadStage, string>;
  const backHref = (() => {
    if (cursorStack.length === 0 && !sp.cursor) return null;
    const { cursor: prev, stack } = popCursor(cursorStack);
    const params = baseParams();
    // popCursor returns the cursor that produced the PREVIOUS page; when the
    // stack held a single entry the previous page is page 1 (no cursor param).
    if (cursorStack.length > 1 && prev) params.set('cursor', prev);
    if (stack.length > 0) params.set('stack', serializeCursorStack(stack));
    const qs = params.toString();
    return `/${locale}/app/leads${qs ? `?${qs}` : ''}`;
  })();
  const nextHref = nextCursorParam
    ? (() => {
        const params = baseParams();
        params.set('cursor', nextCursorParam);
        const stack = sp.cursor ? pushCursor(cursorStack, sp.cursor) : cursorStack;
        // Page 1 -> page 2 pushes nothing: "no cursor" IS page 1.
        if (stack.length > 0) params.set('stack', serializeCursorStack(stack));
        return `/${locale}/app/leads?${params.toString()}`;
      })()
    : null;

  return (
    <section>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50">
            {t('title')}
          </h1>
          {totalLeads > 0 && (
            <p className={`mt-2 ${APP_EYEBROW} text-neutral-400`}>
              {t('count', { count: totalLeads })}
            </p>
          )}
        </div>
        {/* Searching an empty lead bank only adds noise; the onboarding empty
            state below carries the CTAs instead. */}
        {totalLeads > 0 && (
        <div className="w-full max-w-sm">
          <form method="get" className="w-full">
            {Array.from(baseParams().entries())
              .filter(([name]) => name !== 'q')
              .map(([name, value]) => (
                <input key={name} type="hidden" name={name} value={value} />
              ))}
            <input
              type="search"
              name="q"
              defaultValue={q ?? ''}
              aria-label={t('searchLabel')}
              placeholder={t('searchPlaceholder')}
              className={APP_INPUT}
            />
          </form>
          <p className={`mt-2 flex flex-wrap items-center gap-1.5 ${APP_EYEBROW} text-neutral-400`}>
            <span>{t('searchExamplesTitle')}</span>
            {(
              [
                t('searchExample1'),
                t('searchExample2'),
                t('searchExample3'),
              ] as const
            ).map((example) => (
              <Link
                key={example}
                href={`/${locale}/app/leads?q=${encodeURIComponent(example)}`}
                className="inline-flex min-h-8 items-center rounded-md border border-white/[0.08] bg-surface-elevated px-2.5 text-neutral-300 transition-colors duration-150 ease-out hover:border-sand-300/40 hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
              >
                {example}
              </Link>
            ))}
          </p>
        </div>
        )}
      </header>

      {totalLeads > 0 && (
        <MobileCollapsible
          label={
            activeFilterCount > 0
              ? t('filters.toggleActive', { count: activeFilterCount })
              : t('filters.toggle')
          }
          defaultOpen={activeFilterCount > 0}
        >
          <FilterChipBar
            locale={locale}
            q={q}
            state={filters.state}
            stage={filters.stage}
            temp={filters.temperature}
            hasBudget={!!filters.hasBudget}
            dormant={!!filters.dormant}
            sort={sort}
            labels={{
              state: t('filters.state'),
              stage: t('filters.stage'),
              temp: t('filters.temp'),
              hasBudget: t('filters.hasBudget'),
              dormant: t('filters.dormant'),
              sort: t('filters.sort'),
              sortRecency: t('filters.sortRecency'),
              sortBudget: t('filters.sortBudget'),
              clearFilters: t('filters.clearFilters'),
              stateSoft: t('state.soft'),
              stateQualified: t('state.qualified'),
              tempHot: t('row.temperature.hot'),
              tempWarm: t('row.temperature.warm'),
              tempCold: t('row.temperature.cold'),
              stageLabels,
            }}
          />
        </MobileCollapsible>
      )}

      {rows.length === 0 && isFiltered && totalLeads > 0 ? (
        <div className="mx-auto mt-16 max-w-md" data-testid="no-match-empty">
          <div className={`${APP_CARD} p-8 text-center`}>
            <h2 className="font-display text-xl font-semibold leading-snug tracking-tight text-neutral-50">
              {t('noMatch.title')}
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-neutral-400">
              {t('searchEmpty')}
            </p>
            <Link
              href={`/${locale}/app/leads`}
              className={`mt-6 ${APP_BTN_SECONDARY} text-sand-200 hover:text-sand-100`}
            >
              {t('noMatch.clear')}
            </Link>
          </div>
        </div>
      ) : rows.length === 0 && totalLeads > 0 ? (
        <div className="mx-auto mt-16 max-w-md" data-testid="all-sleeping-empty">
          <div className={`${APP_CARD} p-8 text-center`}>
            <h2 className="font-display text-xl font-semibold leading-snug tracking-tight text-neutral-50">
              {t('allSleeping.title')}
            </h2>
            <p className="mt-4 text-sm leading-relaxed text-neutral-400">
              {t('allSleeping.body')}
            </p>
            <Link
              href={`/${locale}/app/leads?dormant=1`}
              className={`mt-6 ${APP_BTN_SECONDARY} text-sand-200 hover:text-sand-100`}
            >
              {t('allSleeping.cta')}
            </Link>
          </div>
        </div>
      ) : rows.length === 0 ? (
        <div className="mx-auto mt-16 max-w-md" data-testid="onboarding-empty">
          <div className={`${APP_CARD} p-8 text-center`}>
            <h2 className="font-display text-xl font-semibold leading-snug tracking-tight text-neutral-50">
              {t('emptyTitle')}
            </h2>
            <ol className="mt-8 space-y-5 text-left">
              {emptySteps.map((key, i) => (
                <li key={key} className="flex gap-3">
                  <span className="flex-none pt-0.5 font-mono text-xs tabular-nums text-sand-200">
                    {String(i + 1).padStart(2, '0')}
                  </span>
                  <span className="text-sm leading-relaxed text-neutral-400">
                    {t(key)}
                  </span>
                </li>
              ))}
            </ol>
            {profile?.slug && (
              <div className="mt-8">
                <CopyLink
                  value={publicProfileUrlAbsolute(profile.slug)}
                  copyLabel={t('emptyCopyLink')}
                  copiedLabel={t('detail.copied')}
                  errorLabel={tCommon('copyError')}
                />
              </div>
            )}
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              {!profile?.slug && (
                <Link
                  href={`/${locale}/app/settings`}
                  className={`${APP_BTN_SECONDARY} border-sand-300/40 bg-sand-300/[0.08] text-sand-100 hover:bg-sand-300/[0.15]`}
                >
                  {t('emptyCtaProfile')}
                </Link>
              )}
              {whatsappEnabled && (
                <Link
                  href={`/${locale}/app/whatsapp`}
                  className={`${APP_BTN_SECONDARY} text-sand-200 hover:text-sand-100`}
                >
                  {t('emptyCtaWhatsapp')}
                </Link>
              )}
              <Link
                href={`/${locale}/app/listings/new`}
                className={`${APP_BTN_SECONDARY} text-sand-200 hover:text-sand-100`}
              >
                {t('emptyCtaListing')}
              </Link>
              <Link
                href={`/${locale}/app/leads/import`}
                className={`${APP_BTN_SECONDARY} text-sand-200 hover:text-sand-100`}
              >
                {t('import.entry')}
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <ul
          className="mt-10 divide-y divide-white/[0.06] border-y border-white/[0.06]"
          data-testid="leads-list"
        >
          {rows.map((lead) => {
            const prefs = lead.preferences ?? {};
            const bits = prefBits(
              prefs,
              {
                beds: tListings('field.beds').toLowerCase(),
                baths: tListings('field.baths').toLowerCase(),
              },
              t,
              locale,
            );
            const buyerLabel = formatBuyerLabel({
              buyerJid: lead.buyerJid,
              buyerName: lead.buyerName,
              webFallback: t('webBuyerLabel'),
              waFallback: t('waBuyerLabel'),
            });
            // A digit from a phone number is not a monogram; unnamed buyers
            // get a phone glyph instead so the column reads consistently.
            const nameInitial = buyerLabel.replace(/[^\p{Alpha}]/gu, '').charAt(0).toUpperCase();
            const temperature = leadTemperature(lead.lastMessageAt);
            const ago = timeAgo(lead.lastMessageAt, locale);
            const detailHref = `/${locale}/app/leads/${lead.id}`;
            const inboxHref = enrichments.get(lead.id)?.canOpenConversation
              ? `/${locale}/app/inbox/${lead.conversationId}`
              : null;
            return (
              <li
                key={lead.id}
                data-testid="lead-row"
                data-temperature={temperature}
                className="relative grid grid-cols-[auto_1fr_auto] items-center gap-3 py-5 md:gap-6"
              >
                <span
                    aria-hidden="true"
                    className="flex h-10 w-10 items-center justify-center rounded-full border border-white/[0.08] bg-surface-elevated font-display text-sm font-medium text-neutral-100"
                  >
                    {nameInitial || <Phone size={16} aria-hidden="true" className="text-neutral-400" />}
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <Link
                        href={detailHref}
                        className="font-display text-base font-medium tracking-tight text-neutral-50 outline-none before:absolute before:inset-0 before:rounded-2xl before:content-[''] focus-visible:before:ring-2 focus-visible:before:ring-sand-300/40"
                      >
                        {buyerLabel}
                      </Link>
                      <span className="font-mono text-xs tabular-nums text-neutral-400">
                        {ago ?? t('row.noActivity')}
                      </span>
                    </div>
                    {bits.length > 0 && (
                      <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm tabular-nums text-neutral-300">
                        {bits.map((b, i) => (
                          <span key={i}>{b}</span>
                        ))}
                      </div>
                    )}
                    {(() => {
                      const enr = enrichments.get(lead.id);
                      const lastMsg = enr?.lastMessagePreview?.trim();
                      if (!lastMsg) {
                        return prefs.notes ? (
                          <div className="mt-2 line-clamp-2 max-w-[60ch] text-xs italic text-neutral-400">
                            {'\u201C'}{prefs.notes}{'\u201D'}
                          </div>
                        ) : null;
                      }
                      const author = enr
                        ? messageAuthor({
                            direction: enr.lastMessageDirection ?? 'system',
                            waMessageId: enr.lastMessageWaId,
                            bodyText: lastMsg,
                            aiMeta: enr.lastMessageAiMeta,
                          })
                        : ('system' as const);
                      const p = leadPreviewPrefix(author);
                      const prefix =
                        p === 'ai'
                          ? (instance?.capabilities.ai ? t('row.aiPrefix', { brand }) : `${brand}:`)
                          : p === 'you'
                            ? t('row.youPrefix')
                            : null;
                      return (
                        <div className="mt-2 line-clamp-2 max-w-[60ch] text-xs text-neutral-300">
                          {prefix !== null && <span className="text-neutral-400">{prefix}</span>}{' '}
                          {author === 'escalation' ? extractEscalationAsk(lastMsg) : lastMsg}
                        </div>
                      );
                    })()}
                    {(() => {
                      const enr = enrichments.get(lead.id);
                      if (!enr?.sourceListingLabel) return null;
                      return (
                        <div className="mt-2 inline-flex items-center gap-1.5 rounded-md border border-sand-300/20 bg-sand-300/[0.04] px-2 py-0.5 text-xs font-medium text-sand-200/90">
                          <House size={11} weight="fill" aria-hidden="true" className="text-sand-200/80" />
                          <span className="line-clamp-1 max-w-[28ch]">
                            {enr.sourceListingLabel}
                          </span>
                        </div>
                      );
                    })()}
                    {prefs.agentNotes && (
                      <div className="mt-2 max-w-[60ch] rounded-lg border border-sand-300/25 bg-sand-300/[0.04] px-2.5 py-1.5 text-xs text-sand-100">
                        {prefs.agentNotes}
                      </div>
                    )}
                  </div>
                <div className="relative flex items-center gap-2 sm:gap-3">
                  {inboxHref && (
                    <Link
                      href={inboxHref}
                      data-testid="lead-reply-cta"
                      className="relative inline-flex min-h-8 items-center rounded-lg border border-sand-300/40 bg-sand-300/[0.08] px-3 text-xs font-medium text-sand-100 transition-colors duration-150 ease-out hover:bg-sand-300/[0.14] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-['']"
                    >
                      {t('row.reply')}
                    </Link>
                  )}
                  <StatusBadge
                    tone={TEMPERATURE_TONE[temperature]}
                    icon={TEMPERATURE_ICON[temperature]}
                    testId="temperature-pill"
                    label={t(`row.temperature.${temperature}` as 'row.temperature.hot')}
                  />
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {(backHref || nextHref) && (
        <div className="mt-8 flex flex-wrap items-center justify-center gap-3">
          {backHref && (
            <Link
              href={backHref}
              className={`${APP_BTN_SECONDARY} text-sand-200 hover:text-sand-100`}
            >
              {t('pagination.back')}
            </Link>
          )}
          {nextHref && (
            <Link
              href={nextHref}
              className={`${APP_BTN_SECONDARY} text-sand-200 hover:text-sand-100`}
            >
              {t('pagination.loadMore')}
            </Link>
          )}
        </div>
      )}
    </section>
  );
}

function prefBits(
  prefs: {
    beds?: number;
    baths?: number;
    budgetMinUsd?: number;
    budgetMaxUsd?: number;
    budgetCurrency?: string;
    budgetNativeMin?: number;
    budgetNativeMax?: number;
    neighborhoods?: string[];
    timeline?: string;
    financing?: string;
    rentalQualification?: {
      incomeCoverageClaimed?: number;
      guaranteesAvailable?: string[];
      occupants?: string;
    };
  },
  units: { beds: string; baths: string },
  t: ((k: string, values?: Record<string, string | number>) => string) & {
    has?: (k: string) => boolean;
  },
  locale: string,
): string[] {
  const out: string[] = [];
  if (prefs.beds) out.push(`${prefs.beds} ${units.beds}`);
  if (prefs.baths) out.push(`${prefs.baths} ${units.baths}`);
  const nativeCcy = prefs.budgetCurrency && prefs.budgetCurrency !== 'USD' ? prefs.budgetCurrency : null;
  if (nativeCcy && (prefs.budgetNativeMin || prefs.budgetNativeMax)) {
    const fmt = (n: number) => n.toLocaleString(locale);
    if (prefs.budgetNativeMin && prefs.budgetNativeMax) {
      out.push(`${nativeCcy} ${fmt(prefs.budgetNativeMin)} - ${fmt(prefs.budgetNativeMax)}`);
    } else if (prefs.budgetNativeMax) {
      out.push(`${nativeCcy} ≤ ${fmt(prefs.budgetNativeMax)}`);
    } else if (prefs.budgetNativeMin) {
      out.push(`${nativeCcy} ≥ ${fmt(prefs.budgetNativeMin!)}`);
    }
  } else if (prefs.budgetMinUsd && prefs.budgetMaxUsd) {
    const lo = formatPrice(prefs.budgetMinUsd * 100, 'USD', locale);
    const hi = formatPrice(prefs.budgetMaxUsd * 100, 'USD', locale);
    out.push(`${lo} - ${hi}`);
  } else if (prefs.budgetMaxUsd) {
    out.push(`≤ ${formatPrice(prefs.budgetMaxUsd * 100, 'USD', locale)}`);
  } else if (prefs.budgetMinUsd) {
    out.push(`≥ ${formatPrice(prefs.budgetMinUsd * 100, 'USD', locale)}`);
  }
  if (prefs.neighborhoods && prefs.neighborhoods.length > 0) {
    out.push(prefs.neighborhoods.join(', '));
  }
  if (prefs.timeline) {
    out.push(localizePrefValue(t, 'timeline', prefs.timeline));
  }
  if (prefs.financing) {
    out.push(localizePrefValue(t, 'financing', prefs.financing));
  }
  if (prefs.rentalQualification) {
    const q = prefs.rentalQualification;
    if (q.incomeCoverageClaimed) {
      out.push(t('incomeCoverage', { n: q.incomeCoverageClaimed }));
    }
    if (q.guaranteesAvailable?.length) {
      for (const g of q.guaranteesAvailable) out.push(g);
    }
    if (q.occupants) out.push(q.occupants);
  }
  return out;
}
