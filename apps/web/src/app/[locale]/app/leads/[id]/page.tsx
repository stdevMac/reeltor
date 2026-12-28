import { budgetCurrencies, budgetFields, leadBudgetCurrency } from '@/lib/lead-budget';
import { listingLabel } from '@/lib/listing-label';
import { publicFacts } from '@/lib/public-facts';
import { publicListingTitle } from '@reeltor/listings/public-title';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { isUuid } from '@/lib/uuid';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { getInstanceConfig } from '@/lib/instance-config';
import { eq, inArray } from 'drizzle-orm';
import { ArrowLeft, ArrowRight, Circle, Flame, House } from '@phosphor-icons/react/dist/ssr';
import {
  agentProfile,
  conversations,
  db,
  LEAD_STAGES,
  listings,
  organizations,
  resolveWorkspaceScope,
  users,
  type LeadStage,
} from '@reeltor/db';
import {
  getStoredMatchListingsForLead,
  rankListingsForLead,
} from '@reeltor/listings';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { getLead, getLeadMessageCount } from '@/lib/leads';
import { leadEventText } from '@/lib/lead-event-text';
import { loadLeadTimeline } from '@/lib/lead-timeline';
import { listTeammates } from '@/lib/team';
import { getConversationWithMessages } from '@/lib/threads';
import { formatPrice } from '@/lib/format-price';
import { localizePrefValue } from '@/lib/lead-pref-labels';
import {
  formatBuyerLabel,
  formatBuyerPhone,
  formatPrefsPhone,
  leadTemperature,
  timeAgo,
} from '@/lib/lead-temperature';
import {
  addLeadNoteAction,
  assignLeadAction,
  claimLeadAction,
  mergeLeadAction,
  updateLeadAgentNotesAction,
  updateLeadStateAction,
  updateLeadStageStageAction,
  updateLeadPreferencesAction,
  deleteLeadAction,
} from '../_actions';
import { findDuplicateCandidates } from '@/lib/lead-duplicates';
import { QuickActions } from './_components/quick-actions';
import { EditablePrefRow } from './_components/editable-pref-row';
import { DeleteLeadButton } from './_components/delete-lead-button';
import { MessagePreview } from './_components/message-preview';
import { StateChanger } from './_components/state-changer';
import { StageChanger } from './_components/stage-changer';
import { AssignLead } from './_components/assign-lead';
import { MergeDuplicates } from './_components/merge-duplicates';
import { LeadTimeline } from './_components/lead-timeline';
import { scoreBand } from '../_components/score-band';
import { matchFactorDisplay } from '../_components/match-factor-label';
import { ShareVideoActions } from '@/app/[locale]/app/_components/share-video-actions';
import { buildWhatsAppShareText } from '@/app/[locale]/app/_components/share-text';
import { env } from '@/env';
import { StatusBadge } from '@/app/[locale]/_components/status-badge';
import {
  APP_BADGE,
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_EYEBROW,
  APP_INPUT,
} from '@/components/app-chrome';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  if (!isUuid(id)) return { title: t('leads') };
  // Agents juggle several buyer tabs at once; the buyer's name (or number)
  // is what tells them apart. Single-row lookup, cheap to repeat in the page.
  const user = await ensureUser();
  const lead = await getLead(user.id, id);
  if (!lead) return { title: t('leads') };
  const tLeads = await getTranslations({ locale, namespace: 'leads' });
  return {
    title: formatBuyerLabel({
      buyerJid: lead.buyerJid,
      buyerName: lead.buyerName,
      webFallback: tLeads('webBuyerLabel'),
      waFallback: tLeads('waBuyerLabel'),
    }),
  };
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

export default async function LeadDetailPage({
  params,
}: {
  params: Promise<{ locale: string; id: string }>;
}) {
  const { locale, id } = await params;
  setRequestLocale(locale);
  const [t, tCommon, tListings, tInbox, tShare, instance] = await Promise.all([
    getTranslations({ locale, namespace: 'leads' }),
    getTranslations({ locale, namespace: 'common' }),
    getTranslations({ locale, namespace: 'listings' }),
    getTranslations({ locale, namespace: 'inbox' }),
    getTranslations({ locale, namespace: 'share' }),
    getInstanceConfig().catch(() => null),
  ]);
  const brand = instance?.productName || 'Realtor';
  if (!isUuid(id)) notFound();
  const user = await ensureUser();
  const lead = await getLead(user.id, id);
  if (!lead) notFound();

  const prefs = lead.preferences ?? {};
  const buyerPhone =
    formatBuyerPhone(lead.buyerJid) ??
    formatPrefsPhone((prefs as { phone?: unknown }).phone);
  const waPhoneDigits = buyerPhone?.replace(/\D/g, '');
  const buyerLabel = formatBuyerLabel({
    buyerJid: lead.buyerJid,
    buyerName: lead.buyerName,
    webFallback: t('webBuyerLabel'),
    waFallback: t('waBuyerLabel'),
  });
  const temperature = leadTemperature(lead.lastMessageAt);
  const ago = timeAgo(lead.lastMessageAt, locale);

  // Source listing — the listing the originating conversation is tied to.
  // Two short round-trips keep the join readable; both share `await`-ing
  // the conversation row, which we already need for the preview.
  const sourceListingRow = lead.conversationId
    ? await (async () => {
        const [conv] = await db
          .select({ listingId: conversations.listingId })
          .from(conversations)
          .where(eq(conversations.id, lead.conversationId!));
        if (!conv?.listingId) return null;
        const [row] = await db
          .select({
            id: listings.id,
            slug: listings.slug,
            userId: listings.userId,
            title: listings.title,
            addressPublicPart: listings.addressPublicPart,
            addressFull: listings.addressFull,
          })
          .from(listings)
          .where(eq(listings.id, conv.listingId));
        return row ?? null;
      })()
    : null;

  // Metadata strip values
  const [messageCount, profileRows] = await Promise.all([
    getLeadMessageCount(lead.conversationId ?? null),
    db
      .select({ timezone: agentProfile.timezone, market: agentProfile.market })
      .from(agentProfile)
      .where(eq(agentProfile.userId, user.id))
      .limit(1),
  ]);
  const timeZone = profileRows[0]?.timezone || 'UTC';

  // Matched listings — lazy compute when empty so first-time visitors
  // still see a populated panel.
  let matches = await getStoredMatchListingsForLead(user.id, lead.id, 3);
  if (matches.length === 0) {
    await rankListingsForLead(user.id, lead, { limit: 10, persist: true });
    matches = await getStoredMatchListingsForLead(user.id, lead.id, 3);
  }
  const matchesWithThumbs = await Promise.all(
    matches.map(async (m) => ({
      ...m,
      thumbnailUrl: m.thumbnailR2Key
        ? await publicDownload(m.thumbnailR2Key, 3600).catch(() => null)
        : null,
    })),
  );

  // Conversation preview — last 3 messages, reusing the inbox bubble look.
  const convDetail = lead.conversationId
    ? await getConversationWithMessages(user.id, lead.conversationId, 3)
    : null;

  // Timeline of dated notes + system events (CRM follow-up engine).
  const timeline = await loadLeadTimeline(user.id, lead.id);
  const actorIds = [
    ...new Set(
      timeline
        .flatMap((e) => [e.actorUserId, (e.data as { toUserId?: string } | null)?.toUserId])
        .filter((id): id is string => Boolean(id)),
    ),
  ];
  const authorNames = new Map<string, string>();
  if (actorIds.length > 0) {
    const authorRows = await db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(inArray(users.id, actorIds));
    for (const row of authorRows) {
      authorNames.set(row.id, row.name?.trim() || row.email);
    }
  }

  // Bound server actions
  const updateNotes = updateLeadAgentNotesAction.bind(null, locale, lead.id);
  const addNote = addLeadNoteAction.bind(null, locale, lead.id);
  const updateState = updateLeadStateAction.bind(null, locale, lead.id);
  const updateStage = updateLeadStageStageAction.bind(null, locale, lead.id);
  const deleteAction = deleteLeadAction.bind(null, locale, lead.id);
  const assignAction = assignLeadAction.bind(null, locale, lead.id);
  const claimAction = claimLeadAction.bind(null, locale, lead.id);
  const mergeAction = mergeLeadAction.bind(null, locale, lead.id);
  const scope = await resolveWorkspaceScope(user.id);
  // Managers and viewers can open a teammate's lead, but only its own agent may
  // change it (the server actions enforce the same rule).
  const canEdit =
    lead.userId === user.id &&
    !(scope.kind === 'organization' && scope.role === 'viewer');
  // A teammate's listing opens only for those who see the whole team.
  const sourceListingHref =
    sourceListingRow?.userId === user.id
      ? `/${locale}/app/listings/${sourceListingRow.id}`
      : sourceListingRow &&
          scope.kind === 'organization' &&
          (scope.role === 'manager' || scope.role === 'viewer')
        ? `/${locale}/app/listings/company/${sourceListingRow.id}`
        : null;
  const sourceListingLabel = sourceListingRow && (
    <>
      <House size={12} weight="fill" aria-hidden="true" className="text-sand-200/80" />
      <span>
        {t('detail.sourceListing')} · {listingLabel(sourceListingRow) ?? sourceListingRow.slug}
      </span>
    </>
  );
  const canClaim =
    canEdit &&
    lead.assignedAt != null &&
    lead.claimedAt == null;
  const duplicateCandidates = canEdit
    ? await findDuplicateCandidates(user.id, lead.id)
    : [];
  const mergeCandidates = duplicateCandidates.map((c) => ({
    id: c.id,
    label:
      c.buyerName?.trim() ||
      formatBuyerPhone(c.buyerJid) ||
      formatBuyerLabel({
        buyerJid: c.buyerJid,
        buyerName: c.buyerName,
        webFallback: t('webBuyerLabel'),
        waFallback: t('waBuyerLabel'),
      }),
    score: c.score,
    reason: c.reason,
  }));
  const stageLabels = Object.fromEntries(
    LEAD_STAGES.map((s) => [s, t(`stage.${s}` as 'stage.new')]),
  ) as Record<LeadStage, string>;
  const prefAction = (field: string) =>
    updateLeadPreferencesAction.bind(null, locale, lead.id, field);

  // Manager-only reassignment. Personal workspaces have nobody to assign to.
  let assignMembers: { userId: string; name: string }[] = [];
  const canAssign =
    scope.kind === 'organization' && scope.role === 'manager';
  if (canAssign) {
    const [org] = await db
      .select({ ownerUserId: organizations.ownerUserId })
      .from(organizations)
      .where(eq(organizations.id, scope.orgId));
    if (org) {
      const teammates = await listTeammates(scope.orgId, org.ownerUserId);
      assignMembers = teammates.map((m) => ({
        userId: m.userId,
        name: m.name,
      }));
    }
  }

  // Compose the preference rows. Keep the labels & formatting localized.
  const budgetCcy = leadBudgetCurrency(prefs, profileRows[0]?.market);
  const [budgetMinField, budgetMaxField] = budgetFields(budgetCcy);
  const budgetMinVal = prefs[budgetMinField];
  const budgetMaxVal = prefs[budgetMaxField];
  const currencies = budgetCurrencies(profileRows[0]?.market, budgetCcy);
  // Native budgets are stored in whole units (not cents); formatMoney takes
  // cents, so × 100 to render. Currency is the buyer's quoted currency.
  const fmtMoney = (n?: number) =>
    n != null ? formatPrice(n * 100, budgetCcy, locale) : '';

  // Timeline/financing are extracted by the LLM as free-form short
  // strings (e.g. "30_days", "asap", "needs_mortgage"). We keep the
  // edit UI as text inputs so any value the extractor emits can be
  // corrected without us having to enumerate every possible enum.

  return (
    <section className="mx-auto max-w-[960px]">
      <Link
        href={`/${locale}/app/leads`}
        className="-my-2 inline-flex min-h-9 items-center gap-1.5 rounded-lg text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
      >
        <ArrowLeft size={14} weight="bold" aria-hidden="true" />
        <span>{t('detail.backToLeads')}</span>
      </Link>

      {/* Header */}
      <header className="mt-6 border-b border-white/[0.08] pb-7">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 md:text-4xl">
              {buyerLabel}
            </h1>
            <p className={`mt-2 ${APP_EYEBROW} tabular-nums text-neutral-400`}>
              {ago ?? t('row.noActivity')}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge
              tone={TEMPERATURE_TONE[temperature]}
              icon={TEMPERATURE_ICON[temperature]}
              size="md"
              label={t(`row.temperature.${temperature}` as 'row.temperature.hot')}
            />
            {canEdit && (
<StateChanger
              initial={lead.state}
              action={updateState}
              labels={{
                soft: t('state.soft'),
                qualified: t('state.qualified'),
                aria: t('detail.stateAria'),
                error: t('detail.stateError'),
              }}
            />
)}
            <span className={`${APP_BADGE} min-h-9 px-3 py-1 text-neutral-100`}>
              {stageLabels[lead.stage as LeadStage] ?? lead.stage}
            </span>
            <QuickActions
              phone={buyerPhone}
              labels={{
                copy: t('detail.copy'),
                copied: t('detail.copied'),
                openWhatsapp: t('detail.openWhatsapp'),
                webContact: t('detail.webContact'),
              }}
            />
            {convDetail && lead.conversationId && (
              <Link
                href={`/${locale}/app/inbox/${lead.conversationId}`}
                className={`${APP_BTN_SECONDARY} min-h-9 border-sand-300/40 bg-sand-300/[0.08] px-3.5 py-1.5 text-xs text-sand-100 hover:bg-sand-300/[0.14]`}
              >
                <span>{t('detail.openConversation')}</span>
                <ArrowRight size={12} weight="bold" aria-hidden="true" />
              </Link>
            )}
          </div>
        </div>
        {sourceListingRow &&
          (sourceListingHref ? (
            <Link
              href={sourceListingHref}
              className="mt-4 inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 text-xs font-medium text-neutral-300 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:text-neutral-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
            >
              {sourceListingLabel}
            </Link>
          ) : (
            <p className="mt-4 inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 text-xs font-medium text-neutral-300">{sourceListingLabel}</p>
          ))}
        {canEdit && (
<StageChanger
          current={(lead.stage as LeadStage) ?? 'new'}
          action={updateStage}
          labels={{
            stageAria: t('detail.stageAria'),
            reasonLabel: t('detail.stageReasonLabel'),
            reasonPlaceholder: t('detail.stageReasonPlaceholder'),
            submit: t('detail.stageSave'),
            stageLabels,
          }}
        />
)}
        {canAssign && (
          <AssignLead
            action={assignAction}
            members={assignMembers}
            currentUserId={lead.userId}
            labels={{
              title: t('detail.assignTitle'),
              submit: t('detail.assignSubmit'),
              unavailable: t('detail.assignUnavailable'),
            }}
          />
        )}
        {canClaim && (
          <form action={claimAction} className="mt-3" data-testid="claim-lead">
            <button
              type="submit"
              className={APP_BTN_PRIMARY}
            >
              {t('detail.claimLead')}
            </button>
          </form>
        )}
        {mergeCandidates.length > 0 && (
          <MergeDuplicates
            candidates={mergeCandidates}
            action={mergeAction}
            labels={{
              title: t('detail.mergeTitle'),
              subtitle: t('detail.mergeSubtitle'),
              reasonPhone: t('detail.mergeReasonPhone'),
              reasonName: t('detail.mergeReasonName'),
              submit: t('detail.mergeSubmit'),
              empty: t('detail.mergeEmpty'),
            }}
          />
        )}
      </header>

      {/* Metadata strip */}
      <div className={`mt-5 flex flex-wrap items-center gap-x-4 gap-y-1 ${APP_EYEBROW} tabular-nums text-neutral-400`}>
        <span>
          {t('detail.created', {
            time: timeAgo(lead.createdAt, locale) ?? '—',
          })}
        </span>
        <span className={APP_BADGE}>
          <span
            aria-hidden="true"
            className={`h-1.5 w-1.5 rounded-full ${lead.state === 'qualified' ? 'bg-emerald-400' : 'bg-neutral-400'}`}
          />
          {t(`state.${lead.state}` as 'state.soft')}
        </span>
        <span aria-hidden="true">·</span>
        <span>
          {t('detail.messageCount', { count: messageCount })}
        </span>
        {ago && (
          <>
            <span aria-hidden="true">·</span>
            <span>{t('detail.lastReply', { time: ago })}</span>
          </>
        )}
      </div>

      {/* Buyer preferences + conversation + agent notes — the agent's working
          block (understand what the buyer wants, read what they said, record
          notes) sits directly under the header so the notes editor isn't
          buried beneath the matched-listings grid. Matches follow as the CTA. */}
      <section className="mt-12 grid grid-cols-1 gap-10 md:grid-cols-[1.3fr_1fr]">
        <div>
          <h2 className={`${APP_EYEBROW} text-sand-200`}>
            {t('detail.preferencesTitle')}
          </h2>
          <dl className="mt-4 border-y border-white/[0.05]">
            <EditablePrefRow
              readOnly={!canEdit}
              label={tListings('field.beds')}
              display={prefs.beds != null ? String(prefs.beds) : ''}
              rawValue={prefs.beds != null ? String(prefs.beds) : ''}
              kind="number"
              numberMin={0}
              numberMax={20}
              action={prefAction('beds')}
              labels={{
                editAria: t('detail.editFieldAria', {
                  field: tListings('field.beds'),
                }),
                saving: t('detail.saving'),
                saved: t('detail.saved'),
                saveError: t('detail.saveError'),
              }}
            />
            <EditablePrefRow
              readOnly={!canEdit}
              label={tListings('field.baths')}
              display={prefs.baths != null ? String(prefs.baths) : ''}
              rawValue={prefs.baths != null ? String(prefs.baths) : ''}
              kind="number"
              numberMin={0}
              numberMax={20}
              action={prefAction('baths')}
              numberStep={0.5}
              labels={{
                editAria: t('detail.editFieldAria', {
                  field: tListings('field.baths'),
                }),
                saving: t('detail.saving'),
                saved: t('detail.saved'),
                saveError: t('detail.saveError'),
              }}
            />
            <EditablePrefRow
              readOnly={!canEdit}
              label={`${t('detail.budgetMin')} (${budgetCcy})`}
              display={budgetMinVal != null ? fmtMoney(budgetMinVal) : ''}
              rawValue={budgetMinVal != null ? String(budgetMinVal) : ''}
              kind="amount"
              placeholder={t('detail.budgetMinPlaceholder')}
              action={prefAction(budgetMinField)}
              labels={{
                editAria: t('detail.editFieldAria', {
                  field: t('detail.budgetMin'),
                }),
                saving: t('detail.saving'),
                saved: t('detail.saved'),
                saveError: t('detail.saveError'),
              }}
            />
            <EditablePrefRow
              readOnly={!canEdit}
              label={`${t('detail.budgetMax')} (${budgetCcy})`}
              display={budgetMaxVal != null ? fmtMoney(budgetMaxVal) : ''}
              rawValue={budgetMaxVal != null ? String(budgetMaxVal) : ''}
              kind="amount"
              placeholder={t('detail.budgetMaxPlaceholder')}
              action={prefAction(budgetMaxField)}
              labels={{
                editAria: t('detail.editFieldAria', {
                  field: t('detail.budgetMax'),
                }),
                saving: t('detail.saving'),
                saved: t('detail.saved'),
                saveError: t('detail.saveError'),
              }}
            />
            {currencies.length > 1 && (
              <EditablePrefRow
                readOnly={!canEdit}
                label={t('detail.budgetCurrency')}
                display={budgetCcy}
                rawValue={budgetCcy}
                kind="select"
                required
                options={currencies.map((code) => ({ value: code, label: code }))}
                action={prefAction('budgetCurrency')}
                labels={{
                  editAria: t('detail.editFieldAria', {
                    field: t('detail.budgetCurrency'),
                  }),
                  saving: t('detail.saving'),
                  saved: t('detail.saved'),
                  saveError: t('detail.saveError'),
                }}
              />
            )}
            <EditablePrefRow
              readOnly={!canEdit}
              label={t('detail.neighborhoods')}
              display={prefs.neighborhoods?.join(', ') ?? ''}
              rawValue={prefs.neighborhoods?.join(', ') ?? ''}
              kind="text"
              placeholder={t('detail.neighborhoodsPlaceholder')}
              action={prefAction('neighborhoods')}
              labels={{
                editAria: t('detail.editFieldAria', {
                  field: t('detail.neighborhoods'),
                }),
                saving: t('detail.saving'),
                saved: t('detail.saved'),
                saveError: t('detail.saveError'),
              }}
            />
            <EditablePrefRow
              readOnly={!canEdit}
              label={t('detail.timeline')}
              display={prefs.timeline ? localizePrefValue(t, 'timeline', prefs.timeline) : ''}
              rawValue={prefs.timeline ?? ''}
              kind="text"
              placeholder={t('detail.timelinePlaceholder')}
              action={prefAction('timeline')}
              labels={{
                editAria: t('detail.editFieldAria', {
                  field: t('detail.timeline'),
                }),
                saving: t('detail.saving'),
                saved: t('detail.saved'),
                saveError: t('detail.saveError'),
              }}
            />
            <EditablePrefRow
              readOnly={!canEdit}
              label={t('detail.financing')}
              display={prefs.financing ? localizePrefValue(t, 'financing', prefs.financing) : ''}
              rawValue={prefs.financing ?? ''}
              kind="text"
              placeholder={t('detail.financingPlaceholder')}
              action={prefAction('financing')}
              labels={{
                editAria: t('detail.editFieldAria', {
                  field: t('detail.financing'),
                }),
                saving: t('detail.saving'),
                saved: t('detail.saved'),
                saveError: t('detail.saveError'),
              }}
            />
          </dl>

          {prefs.notes && (
            <div className="mt-8">
              <h3 className={`${APP_EYEBROW} text-sand-200`}>
                {t('detail.buyerQuote')}
              </h3>
              <blockquote className="mt-3 rounded-2xl border border-white/[0.08] bg-surface p-5 text-sm italic leading-relaxed text-neutral-300">
                &ldquo;{prefs.notes}&rdquo;
              </blockquote>
            </div>
          )}

          {prefs.rentalQualification && (
            <div className="mt-8">
              <h3 className={`${APP_EYEBROW} text-sand-200`}>
                {t('detail.rentalQualification')}
              </h3>
              <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-neutral-300">
                {prefs.rentalQualification.incomeCoverageClaimed != null && (
                  <span>
                    {t('incomeCoverage', {
                      n: prefs.rentalQualification.incomeCoverageClaimed,
                    })}
                  </span>
                )}
                {prefs.rentalQualification.guaranteesAvailable?.map((g) => (
                  <span key={g}>{g}</span>
                ))}
                {prefs.rentalQualification.occupants && (
                  <span>{prefs.rentalQualification.occupants}</span>
                )}
                {prefs.rentalQualification.notes && (
                  <span className="italic">&ldquo;{prefs.rentalQualification.notes}&rdquo;</span>
                )}
              </div>
            </div>
          )}
        </div>

        <div>
          <h2 className={`${APP_EYEBROW} text-sand-200`}>
            {t('detail.conversationTitle')}
          </h2>
          {convDetail && convDetail.messages.length > 0 ? (
            <div className="mt-4 space-y-4">
              {convDetail.messages.map((m) => (
                <MessagePreview
                  key={m.id}
                  direction={m.direction}
                  bodyText={m.bodyText ?? ''}
                  createdAt={m.createdAt.toISOString()}
                  locale={locale}
                  timeZone={timeZone}
                  buyerLabel={buyerLabel}
                  agentLabel={instance?.capabilities.ai ? tInbox('who.reeltorAi', { brand }) : brand}
                  youLabel={tInbox('who.you')}
                  voiceLabel={tInbox('media.voice')}
                  waMessageId={m.waMessageId}
                  aiMeta={m.aiMeta}
                />
              ))}
              {lead.conversationId && (
                <Link
                  href={`/${locale}/app/inbox/${lead.conversationId}`}
                  className="inline-flex items-center gap-1 rounded text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                >
                  <span>{t('detail.openConversation')}</span>
                  <ArrowRight size={12} weight="bold" aria-hidden="true" />
                </Link>
              )}
            </div>
          ) : (
            <p className="mt-4 text-sm text-neutral-400">
              {t('detail.noConversationYet')}
            </p>
          )}

          {canEdit ? (
<form action={updateNotes} className="mt-10">
            <label
              htmlFor="agentNotes"
              className={`block ${APP_EYEBROW} text-sand-200`}
            >
              {t('detail.agentNotesTitle')}
            </label>
            <p className="mt-2 text-xs leading-relaxed text-neutral-400">
              {t('detail.agentNotesHint')}
            </p>
            <textarea
              id="agentNotes"
              name="agentNotes"
              rows={6}
              defaultValue={prefs.agentNotes ?? ''}
              maxLength={4000}
              placeholder={t('detail.agentNotesPlaceholder')}
              className={`mt-3 block ${APP_INPUT} px-4 py-3 leading-relaxed`}
            />
            <div className="mt-3 flex items-center justify-end">
              <button
                type="submit"
                className={APP_BTN_PRIMARY}
              >
                {t('detail.saveNotes')}
              </button>
            </div>
          </form>
) : prefs.agentNotes ? (
            <div className="mt-10">
              <h3 className={`${APP_EYEBROW} text-sand-200`}>
                {t('detail.agentNotesTitle')}
              </h3>
              <p className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-neutral-300">
                {prefs.agentNotes}
              </p>
            </div>
          ) : null}

          <LeadTimeline
            events={timeline}
            describe={(event) =>
              leadEventText(event, t as Parameters<typeof leadEventText>[1], authorNames)
            }
            authorNames={authorNames}
            action={canEdit ? addNote : undefined}
            locale={locale}
            timeZone={timeZone}
            labels={{
              title: t('timelineTitle'),
              placeholder: t('notePlaceholder'),
              submit: t('addNote'),
              empty: t('timelineEmpty'),
              authorAi: instance?.capabilities.ai ? t('authorAi', { brand }) : brand,
              authorSystem: t('authorSystem', { brand }),
            }}
          />
        </div>
      </section>

      {/* Matched listings — the conversion CTA: "now send this buyer a matching
          reel." Placed after the buyer context (prefs / conversation / notes)
          so the page reads understand → act, top to bottom. */}
      <section className="mt-16">
        <div className="flex items-baseline justify-between gap-3">
          <h2 className={`${APP_EYEBROW} text-sand-200`}>
            {t('detail.matchesTitle')}
          </h2>
          {matchesWithThumbs.length > 0 && (
            <Link
              href={`/${locale}/app/leads/${lead.id}/matches`}
              className="-my-2 inline-flex min-h-9 items-center gap-1 rounded text-xs font-medium text-sand-200 transition-colors duration-150 ease-out hover:text-sand-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
            >
              <span>{t('detail.viewAllMatches')}</span>
              <ArrowRight size={12} weight="bold" aria-hidden="true" />
            </Link>
          )}
        </div>

        {matchesWithThumbs.length === 0 ? (
          <p className="mt-4 max-w-[60ch] text-sm leading-relaxed text-neutral-400">
            {t('detail.matchesEmpty')}
          </p>
        ) : (
          <div className="mt-5 grid grid-cols-1 gap-4 sm:grid-cols-3">
            {matchesWithThumbs.map((m) => {
              const label = listingLabel(m) ?? m.slug;
              const publicUrl = m.videoSlug
                ? `${env.APP_URL}/${locale}/v/${m.videoSlug}`
                : null;
              const waText = publicUrl
                ? buildWhatsAppShareText({
                    address: publicListingTitle(publicFacts(m), locale),
                    url: publicUrl,
                  })
                : '';
              return (
              <div
                key={m.listingId}
                className="overflow-hidden rounded-2xl border border-white/[0.08] bg-surface transition-colors duration-150 ease-out hover:border-white/[0.16]"
              >
                <Link
                  href={`/${locale}/app/listings/${m.listingId}`}
                  className="group block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                >
                  <div className="relative aspect-video w-full overflow-hidden bg-surface-elevated">
                    {m.thumbnailUrl ? (
                      /* eslint-disable-next-line @next/next/no-img-element */
                      <img
                        src={m.thumbnailUrl}
                        alt=""
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-neutral-400">
                        <House size={28} aria-hidden="true" />
                      </div>
                    )}
                    <span className="absolute right-3 top-3 rounded-md border border-white/15 bg-canvas/80 px-2 py-0.5 font-mono text-xs font-medium tabular-nums text-neutral-100 backdrop-blur-md">
                      {m.score}/100 · {t(`matches.scoreBand.${scoreBand(m.score)}` as 'matches.scoreBand.strong')}
                    </span>
                  </div>
                  <div className="p-4">
                    <div className="line-clamp-1 font-display text-sm font-medium tracking-tight text-neutral-50 transition-colors duration-150 ease-out group-hover:text-sand-100">
                      {label}
                    </div>
                    <div className="mt-1 font-mono text-xs tabular-nums text-neutral-400">
                      {formatPrice(m.priceCents, m.currency, locale)}
                    </div>
                    {(() => {
                      const d = matchFactorDisplay(m.score, m.breakdown);
                      if (d.kind === 'none') return null;
                      return (
                        <div className="mt-2 text-xs font-medium text-sand-200/90">
                          {d.kind === 'broad'
                            ? t('detail.broadMatch')
                            : t('detail.strongMatchOn', {
                                factor: t(
                                  `matches.factor.${d.factor}` as 'matches.factor.budget',
                                ),
                              })}
                        </div>
                      );
                    })()}
                  </div>
                </Link>
                <div className="border-t border-white/[0.06] px-4 py-3">
                  {publicUrl ? (
                    <ShareVideoActions
                      publicUrl={publicUrl}
                      waText={waText}
                      waPhoneDigits={waPhoneDigits}
                      labels={{
                        copy: tShare('copy'),
                        copied: tShare('copied'),
                        whatsapp: tShare('whatsapp'),
                      }}
                      size="sm"
                    />
                  ) : (
                    <Link
                      href={`/${locale}/app/listings/${m.listingId}`}
                      className="-my-2 inline-flex min-h-9 items-center rounded text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
                    >
                      {t('noVideoYet')}
                    </Link>
                  )}
                </div>
              </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Footer */}
      <footer className="mt-16 flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.08] pt-6">
        <div className={`${APP_EYEBROW} text-neutral-400`}>
          {/* The heading already shows the name; the ID line is where the
              raw number lives for agents cross-checking their phone. */}
          {t('detail.buyerId')}: <span className="font-mono tabular-nums text-neutral-200">{buyerPhone ?? buyerLabel}</span>
        </div>
        {canEdit && (
<DeleteLeadButton
          action={deleteAction}
          labels={{
            trigger: t('detail.deleteLead'),
            confirm: t('detail.deleteConfirm'),
            confirmAction: tCommon('confirm'),
            cancel: tCommon('cancel'),
          }}
        />
)}
      </footer>
    </section>
  );
}
