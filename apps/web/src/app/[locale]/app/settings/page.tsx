import Link from 'next/link';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { shownWording } from '@/lib/qualification-wording';
import { locales } from '@reeltor/i18n';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import {
  ALLOWED_TIMEZONES,
  getAgentProfileByUserId,
  getQualificationSchema,
  mergeQualificationQuestions,
} from '@reeltor/listings';
import type { MarketCode } from '@reeltor/listings';
import { PortalFeedRegistry } from '@reeltor/listings/feeds';
import { publicDownload } from '@reeltor/storage-notify/r2';
import { saveAgentProfileAction, type SettingsActionErrorCode } from './_actions';
import { resolveKnowledgeAllowance } from './_knowledge';
import { LogoUploader } from './_components/logo-uploader';
import { AvatarUploader } from './_components/avatar-uploader';
import { CopyLink } from './_components/copy-link';
import { SubmitButton } from '@/components/submit-button';
import { SaveForm } from '@/components/save-form';
import { TagInput } from './_components/tag-input';
import { tzLabel } from '@/lib/tz-label';
import { SlugWarning } from './_components/slug-warning';
import { SavedBanner } from './_components/saved-banner';
import { publicProfileGaps } from '@/lib/profile-completeness';
import { ProfileCompletionCard } from './_components/profile-completion-card';
import { VoiceUpload } from './_components/voice-upload';
import { Select, selectCls } from '@/components/select';
import { DangerZone } from './_components/danger-zone';
import { CalendarConnect } from './_components/calendar-connect';
import { agentCalendarConnections, db, getSettings } from '@reeltor/db';
import { eq } from 'drizzle-orm';
import { getInstanceConfig } from '@/lib/instance-config';
import { HelpLink } from '@/components/help-link';
import { isAdmin } from '@/lib/admin';
import { ExportDataModal } from './_components/export-data-modal';
import { IntegrationsHub } from './_components/integrations-hub';
import { AdminInvitesPanel } from './_components/admin-invites-panel';
import {
  SettingsTabs,
  SettingsTabPanel,
  ActiveTabField,
  SettingsSaveBar,
} from './_components/settings-tabs';
import { languageName } from '@/lib/language-name';
import {
  publicOrigin,
  publicProfileUrlAbsolute,
  publicProfileUrlDisplay,
  publicProfileUrlPrefix,
} from '@/lib/public-url';
import { ArrowRight, ArrowUpRight } from '@phosphor-icons/react/dist/ssr';
import {
  APP_BTN_PRIMARY,
  APP_BTN_SECONDARY,
  APP_CARD,
  APP_EYEBROW,
  APP_INPUT,
  APP_PANEL,
} from '@/components/app-chrome';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'nav' });
  return { title: t('settings') };
}


const ERROR_KEYS: Record<SettingsActionErrorCode, string> = {
  slug_taken: 'errors.slugTaken',
  invalid_slug: 'errors.invalidSlug',
  invalid_phone: 'errors.invalidPhone',
  invalid_display_name: 'errors.invalidDisplayName',
  invalid_languages: 'errors.invalidLanguages',
  invalid_rental_requirements: 'errors.invalidRentalRequirements',
  knowledge_too_many: 'errors.knowledgeTooMany',
  viewer_read_only: 'errors.viewerReadOnly',
  same_number: 'errors.sameNumber',
  generic: 'errors.generic',
};

export default async function SettingsPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    saved?: string;
    tab?: string;
    focus?: string;
    calendar?: string;
  }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const sp = await searchParams;
  const t = await getTranslations({ locale, namespace: 'settings' });
  const tCommon = await getTranslations({ locale, namespace: 'common' });
  const tListings = await getTranslations({ locale, namespace: 'listings' });
  const tHelp = await getTranslations({ locale, namespace: 'help' });
  const user = await ensureUser();
  const profile = await getAgentProfileByUserId(user.id);
  const [calendarConnection] = await db
    .select({
      accountEmail: agentCalendarConnections.accountEmail,
      readBusyEnabled: agentCalendarConnections.readBusyEnabled,
      writeEventsEnabled: agentCalendarConnections.writeEventsEnabled,
      lastSyncError: agentCalendarConnections.lastSyncError,
    })
    .from(agentCalendarConnections)
    .where(eq(agentCalendarConnections.userId, user.id))
    .limit(1);
  const action = saveAgentProfileAction.bind(null, locale);

  const workspaceKnowledgeCap = 50;
  const knowledgeEntries = profile?.agentKnowledge ?? [];
  // Show what this member ACTUALLY has, not the workspace ceiling. In a Team
  // the pool is shared, so "x of 50" was a promise the save action refuses to
  // keep once teammates have taken part of it. `resolveKnowledgeAllowance` is
  // the same helper settings/_actions.ts enforces with, so the counter and the
  // rejection can never disagree.
  const knowledgeAllowance = await resolveKnowledgeAllowance(
    user.id,
    workspaceKnowledgeCap,
  );
  // At/over the headroom: no room to ADD. Over it strictly means the workspace
  // is above cap (downgrade, or teammates claimed the pool) and this member's
  // existing rows are grandfathered — editable, but frozen at their count.
  const knowledgeAtCap = knowledgeAllowance.ownUsed >= knowledgeAllowance.headroom;
  const knowledgeOverCap = knowledgeAllowance.ownUsed > knowledgeAllowance.headroom;
  const knowledgeCounter = knowledgeAllowance.shared
    ? knowledgeAtCap
      // "Your plan's max of {n}" would be a lie here: the pool, not the plan,
      // is what ran out, and {n} is only this member's slice of it.
      ? t('knowledge.teamCapFullHint', { max: knowledgeAllowance.workspaceCap })
      : t('knowledge.capHint', {
          count: knowledgeAllowance.ownUsed,
          max: knowledgeAllowance.maxEntries,
        })
    : knowledgeOverCap
      // Solo over the plan cap (lapsed/downgraded): grandfathered, not demoted.
      ? t('knowledge.overCapHint', {
          count: knowledgeAllowance.ownUsed,
          max: knowledgeAllowance.workspaceCap,
        })
      : knowledgeAtCap
        ? t('knowledge.capReachedHint', { max: knowledgeAllowance.maxEntries })
        : t('knowledge.capHint', {
            count: knowledgeAllowance.ownUsed,
            max: knowledgeAllowance.maxEntries,
          });

  const palette = profile?.palette ?? null;
  // Buyer-facing fields still empty (photo/specialty/city/bio) — drives the
  // public-profile polish nudge below. Empty list → profile already looks good.
  const profileGaps = publicProfileGaps(profile ?? {});
  let logoUrl: string | null = null;
  if (user.brandLogoR2Key) {
    try {
      logoUrl = await publicDownload(user.brandLogoR2Key, 3600);
    } catch {
      logoUrl = null;
    }
  }
  let avatarUrl: string | null = null;
  if (profile?.avatarR2Key) {
    try {
      avatarUrl = await publicDownload(profile.avatarR2Key, 3600);
    } catch {
      avatarUrl = null;
    }
  }

  const [instanceConfig, calSettings] = await Promise.all([
    getInstanceConfig().catch(() => null),
    getSettings(['GOOGLE_CALENDAR_CLIENT_ID', 'GOOGLE_CALENDAR_CLIENT_SECRET']).catch(
      (): Record<string, string | undefined> => ({}),
    ),
  ]);
  const brand = instanceConfig?.productName || 'Realtor';
  const calendarConfigured = Boolean(
    calSettings.GOOGLE_CALENDAR_CLIENT_ID?.trim() &&
      calSettings.GOOGLE_CALENDAR_CLIENT_SECRET?.trim(),
  );

  const userIsAdmin = isAdmin(user);
  const voiceEnabled = process.env.ENABLE_VOICE_TONE === '1';
  const tabDefs = [
    { value: 'profile', label: t('tabs.profile') },
    { value: 'ai', label: t.has('tabs.aiQualification') ? t('tabs.aiQualification') : t('ai.tab') },
    { value: 'brand', label: t('tabs.brand') },
    ...(userIsAdmin
      ? [
          {
            value: 'integrations',
            label: t.has('tabs.integrations') ? t('tabs.integrations') : 'Integrations & Keys',
          },
        ]
      : []),
    {
      value: 'account',
      label: t.has('tabs.accountSystem') ? t('tabs.accountSystem') : t('tabs.account'),
    },
  ];
  const formTabs = ['profile', 'ai', 'brand'];
  const tabAlias: Record<string, string> = {
    credentials: 'profile',
    alquileres: 'ai',
    conocimiento: 'ai',
    voice: 'ai',
  };
  const requestedTab = sp.tab ? (tabAlias[sp.tab] ?? sp.tab) : 'profile';
  const initialTab = tabDefs.some((d) => d.value === requestedTab)
    ? requestedTab
    : 'profile';

  return (
    <section className="max-w-3xl">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 sm:text-4xl">
            {t('title')}
          </h1>
          <p className="mt-3 max-w-[60ch] text-sm leading-relaxed text-neutral-400">
            {t('subtitle', { brand })}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {profile?.slug && (
            <Link
              href={`/${locale}/u/${profile.slug}`}
              target="_blank"
              rel="noopener"
              className={`${APP_BTN_SECONDARY} min-h-9 px-3.5 py-1.5 text-xs`}
            >
              {t('previewPublicProfile')}
              <ArrowUpRight size={14} aria-hidden="true" />
            </Link>
          )}
          <Link
            href={`/${locale}/app/onboarding/interview`}
            className={`${APP_BTN_SECONDARY} min-h-9 px-3.5 py-1.5 text-xs`}
          >
            {t('rerunOnboarding')}
          </Link>
        </div>
      </div>

      {sp.saved === '1' && (
        <SavedBanner>{t('saved')}</SavedBanner>
      )}

      <SettingsTabs
        tabs={tabDefs}
        initialTab={initialTab}
        focusTarget={sp.focus === 'timezone' ? 'timezone' : undefined}
      >
      <SaveForm
        action={action}
        className="max-w-2xl"
        messages={Object.fromEntries(
          Object.entries(ERROR_KEYS).map(([code, key]) => [code, t(key as 'errors.generic')]),
        )}
      >
        <SettingsTabPanel value="profile">
        <ProfileCompletionCard
          gaps={profileGaps}
          labels={{
            title: t('profilePolish.title'),
            body: t('profilePolish.body'),
            complete: t('profilePolish.complete'),
            cta: t('profilePolish.cta'),
            missing: t('profilePolish.missing'),
          }}
          fieldLabels={{
            avatar: t('field.avatar'),
            specialty: t('field.specialty'),
            city: t('field.city'),
            bio: t('field.bio'),
          }}
        />
        <Group label={t('section.identity')} first>
          <div id="profile-avatar" className="scroll-mt-28">
            <AvatarUploader
              initialUrl={avatarUrl}
              initialKey={profile?.avatarR2Key ?? null}
              controlId="profile-avatar-control"
              labels={{
                label: t('field.avatar'),
                hint: t('field.avatarHint'),
                pick: t('avatarPick'),
                uploading: t('logoUploading'),
                remove: t('avatarRemove'),
                alt: t('avatarAlt'),
                uploadError: t('uploadError'),
              }}
            />
          </div>
          <Field label={t('field.slug')} hint={t('field.slugHint')} htmlFor="slug">
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:gap-2">
              <span className="shrink-0 font-mono text-xs text-neutral-400">
                {publicProfileUrlPrefix()}
              </span>
              <input
                id="slug"
                name="slug"
                required
                pattern="[a-z0-9][a-z0-9\-]{1,62}[a-z0-9]"
                defaultValue={profile?.slug ?? ''}
                placeholder="camila-r"
                className={inputCls}
              />
            </div>
            <SlugWarning
              inputId="slug"
              initialValue={profile?.slug ?? ''}
              message={t('field.slugChangeWarning', { brand })}
            />
          </Field>

          <Field
            label={t('field.displayName')}
            hint={t('field.displayNameHint')}
            htmlFor="displayName"
          >
            <input
              id="displayName"
              name="displayName"
              required
              minLength={2}
              maxLength={120}
              defaultValue={profile?.displayName ?? ''}
              className={inputCls}
            />
          </Field>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field
              label={t('field.specialty')}
              hint={t('field.specialtyHint')}
              htmlFor="specialty"
            >
              <input
                id="specialty"
                name="specialty"
                maxLength={120}
                defaultValue={profile?.specialty ?? ''}
                className={inputCls + ' scroll-mt-28'}
              />
            </Field>
            <Field
              label={t('field.city')}
              hint={t('field.cityHint')}
              htmlFor="city"
            >
              <input
                id="city"
                name="city"
                maxLength={120}
                defaultValue={profile?.city ?? ''}
                className={inputCls + ' scroll-mt-28'}
              />
            </Field>
          </div>

          <Field label={t('field.bio')} hint={t('field.bioHint')} htmlFor="bio">
            <textarea
              id="bio"
              name="bio"
              rows={3}
              maxLength={500}
              defaultValue={profile?.bio ?? ''}
              className={inputCls + ' scroll-mt-28'}
            />
          </Field>

          <PublicUrlPreview
            label={t('publicSiteUrl')}
            empty={t('publicSiteUrlEmpty')}
            slug={profile?.slug ?? null}
            locale={locale}
            copyLabel={t('copyLink')}
            copiedLabel={t('copyLinkCopied')}
            errorLabel={tCommon('copyError')}
          />
        </Group>

        <Group label={t('section.whatsapp')}>
          <Field
            label={t('field.personalWhatsapp')}
            hint={t('field.personalWhatsappHint', { brand })}
            htmlFor="personalWhatsappE164"
          >
            <input
              id="personalWhatsappE164"
              name="personalWhatsappE164"
              inputMode="tel"
              placeholder="+5491133334444"
              defaultValue={profile?.personalWhatsappE164 ?? ''}
              className={inputCls + ' font-mono'}
            />
          </Field>
        </Group>

        <Group label={t('section.webChat')}>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 transition-colors duration-150 ease-out has-checked:border-sand-300/60 has-checked:bg-sand-300/[0.06]">
            <input
              type="checkbox"
              name="webChatAi"
              value="1"
              defaultChecked={profile?.webChatAiEnabled ?? true}
              className="mt-0.5 h-3.5 w-3.5 accent-sand-300"
            />
            <span>
              <span className="block text-sm text-neutral-100">
                {t('field.webChatAi')}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-neutral-400">
                {t('field.webChatAiHint')}
              </span>
            </span>
          </label>
          <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 transition-colors duration-150 ease-out has-checked:border-sand-300/60 has-checked:bg-sand-300/[0.06]">
            <input
              type="checkbox"
              name="voiceReplies"
              value="1"
              defaultChecked={profile?.voiceRepliesEnabled ?? false}
              className="mt-0.5 h-3.5 w-3.5 accent-sand-300"
            />
            <span>
              <span className="block text-sm text-neutral-100">
                {t('voiceReplies.title')}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-neutral-400">
                {t('voiceReplies.help')}
              </span>
            </span>
          </label>
          <Field
            label={t('voiceReplies.capLabel')}
            htmlFor="voiceReplyDailyCap"
          >
            <input
              id="voiceReplyDailyCap"
              name="voiceReplyDailyCap"
              type="number"
              min={0}
              max={500}
              defaultValue={profile?.voiceReplyDailyCap ?? ''}
              placeholder="40"
              className={`${inputCls} font-mono tabular-nums`}
            />
          </Field>
          <label className="mt-3 flex cursor-pointer items-start gap-3 rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 transition-colors duration-150 ease-out has-checked:border-sand-300/60 has-checked:bg-sand-300/[0.06]">
            <input
              type="checkbox"
              name="interactiveCarousel"
              value="1"
              defaultChecked={profile?.interactiveCarouselEnabled ?? false}
              className="mt-0.5 h-3.5 w-3.5 accent-sand-300"
            />
            <span>
              <span className="block text-sm text-neutral-100">
                {t('carousel.title')}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-neutral-400">
                {t('carousel.help')}
              </span>
            </span>
          </label>
        </Group>

        <Group label={t('section.portalFeed')}>
          <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/[0.08] bg-surface-elevated px-4 py-3 transition-colors duration-150 ease-out has-checked:border-sand-300/60 has-checked:bg-sand-300/[0.06]">
            <input
              type="checkbox"
              name="portalFeed"
              value="1"
              defaultChecked={profile?.portalFeedEnabled ?? false}
              className="mt-0.5 h-3.5 w-3.5 accent-sand-300"
            />
            <span>
              <span className="block text-sm text-neutral-100">
                {t('portalFeed.title')}
              </span>
              <span className="mt-1 block text-xs leading-relaxed text-neutral-400">
                {t('portalFeed.help')}
              </span>
            </span>
          </label>
          {profile?.slug && profile.portalFeedEnabled && (
            <ul className="space-y-2">
              {PortalFeedRegistry.forMarket(
                profile.market as MarketCode | null,
              ).map((portal) => {
                const url = `${publicOrigin()}/feed/${profile.slug}/${portal.id}.${portal.format}`;
                return (
                  <li
                    key={portal.id}
                    className="flex flex-wrap items-center justify-between gap-2"
                  >
                    <span className="min-w-0">
                      <span className="block text-xs text-neutral-400">
                        {portal.label}
                      </span>
                      <span className="block break-all font-mono text-xs text-neutral-300">
                        {url}
                      </span>
                    </span>
                    <CopyLink
                      value={url}
                      copyLabel={t('copyLink')}
                      copiedLabel={t('copyLinkCopied')}
                      ariaLabel={`${t('copyLink')}: ${portal.label}`}
                      errorLabel={tCommon('copyError')}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </Group>

        <Group label={t('section.credentials')}>
          <Field
            label={t('field.licenseNumber')}
            hint={t('field.licenseNumberHint')}
            htmlFor="licenseNumber"
          >
            <input
              id="licenseNumber"
              name="licenseNumber"
              maxLength={60}
              defaultValue={profile?.licenseNumber ?? ''}
              className={inputCls}
            />
          </Field>

          <div className="block">
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {t('field.areasServed')}
            </span>
            <span className="mt-1.5 block">
              <TagInput
                name="areasServed"
                initial={profile?.areasServed ?? []}
                placeholder={t('field.areasServedPlaceholder')}
                addLabel={t('field.areasServedAdd')}
                removeLabel={t('field.areasServedRemove')}
                ariaLabel={t('field.areasServed')}
              />
            </span>
            <span className="mt-1.5 block text-xs leading-relaxed text-neutral-400">
              {t('field.areasServedHint')}
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field
              label={t('field.instagram')}
              hint={t('field.instagramHint')}
              htmlFor="instagramHandle"
            >
              <input
                id="instagramHandle"
                name="instagramHandle"
                maxLength={120}
                placeholder={t('field.socialPlaceholder')}
                defaultValue={profile?.instagramHandle ?? ''}
                className={inputCls}
              />
            </Field>
            <Field
              label={t('field.tiktok')}
              hint={t('field.tiktokHint')}
              htmlFor="tiktokHandle"
            >
              <input
                id="tiktokHandle"
                name="tiktokHandle"
                maxLength={120}
                placeholder={t('field.socialPlaceholder')}
                defaultValue={profile?.tiktokHandle ?? ''}
                className={inputCls}
              />
            </Field>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <Field
              label={t('field.businessHours')}
              hint={t('field.businessHoursHint')}
              htmlFor="businessHours"
            >
              <input
                id="businessHours"
                name="businessHours"
                maxLength={120}
                placeholder={t('field.businessHoursPlaceholder')}
                defaultValue={profile?.businessHours ?? ''}
                className={inputCls}
              />
            </Field>
            <Field
              label={t('field.timezone')}
              hint={t('field.timezoneHint')}
              htmlFor="timezone"
            >
              <Select
                wrapperClassName="w-full"
                id="timezone"
                name="timezone"
                defaultValue={profile?.timezone ?? ''}
                className={selectCls}
              >
                <option value="">{t('field.timezoneNone')}</option>
                {ALLOWED_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tzLabel(tz)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>

          <Field
            label={t('field.market')}
            hint={t('field.marketHint')}
            htmlFor="market"
          >
            <Select
              wrapperClassName="w-full md:w-64"
              id="market"
              name="market"
              defaultValue={(profile?.market as MarketCode | null | undefined) ?? ''}
              className={selectCls}
            >
              <option value="">—</option>
              <option value="AR">{tListings('marketOptions.AR')}</option>
              <option value="BR">{tListings('marketOptions.BR')}</option>
              <option value="UAE">{tListings('marketOptions.UAE')}</option>
              <option value="US">{tListings('marketOptions.US')}</option>
              <option value="MX">{tListings('marketOptions.MX')}</option>
              <option value="ES">{tListings('marketOptions.ES')}</option>
              <option value="UK">{tListings('marketOptions.UK')}</option>
            </Select>
          </Field>
        </Group>

        <Group label={t('section.languages')}>
          <fieldset>
            <legend className={`block ${APP_EYEBROW} text-neutral-400`}>
              {t('field.languages')}
            </legend>
            <div className="mt-2 flex flex-wrap gap-2">
              {locales.map((code) => (
                <label
                  key={code}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-1.5 text-sm text-neutral-200 transition-colors duration-150 ease-out has-checked:border-sand-300/60 has-checked:bg-sand-300/[0.08] has-checked:text-sand-100"
                >
                  <input
                    type="checkbox"
                    name="languages"
                    value={code}
                    defaultChecked={
                      (profile?.languages ?? []).includes(code) ||
                      // First-time visit (no profile yet): preselect the
                      // viewer's current locale so the field is non-empty.
                      (!profile?.languages && code === locale)
                    }
                    className="h-3.5 w-3.5 accent-sand-300"
                  />
                  {languageName(locale, code)}
                </label>
              ))}
            </div>
            <p className="mt-2 text-xs leading-relaxed text-neutral-400">
              {t('field.languagesHint')}
            </p>
          </fieldset>
        </Group>
        </SettingsTabPanel>

        <SettingsTabPanel value="ai">
        <Group label={t('rentals.title')} first>
          <p className="max-w-[60ch] text-sm leading-relaxed text-neutral-400">
            {t('rentals.subtitle')}
          </p>
        </Group>

        <Group>
          <Field
            label={t('rentals.incomeMultiple')}
            hint={t('rentals.incomeMultipleHint')}
            htmlFor="rentalIncomeMultiple"
          >
            <input
              id="rentalIncomeMultiple"
              name="rentalIncomeMultiple"
              type="number"
              min={1}
              max={10}
              step={0.5}
              defaultValue={profile?.rentalRequirements?.incomeMultiple ?? ''}
              className={inputCls}
            />
          </Field>

          <Field
            label={t('rentals.upfrontMonths')}
            hint={t('rentals.upfrontMonthsHint')}
            htmlFor="rentalUpfrontMonths"
          >
            <input
              id="rentalUpfrontMonths"
              name="rentalUpfrontMonths"
              type="number"
              min={0}
              max={12}
              step={0.5}
              defaultValue={profile?.rentalRequirements?.upfrontMonths ?? ''}
              className={inputCls}
            />
          </Field>
        </Group>

        <Group>
          <div className="block">
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {t('rentals.guarantees')}
            </span>
            <div className="mt-2 flex flex-wrap gap-2">
              {getQualificationSchema(profile?.market ?? null).rental.suggestedGuarantees.map((key) => (
                <label
                  key={key}
                  className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-white/[0.08] bg-surface-elevated px-3 py-1.5 text-sm text-neutral-200 transition-colors duration-150 ease-out has-checked:border-sand-300/60 has-checked:bg-sand-300/[0.08] has-checked:text-sand-100"
                >
                  <input
                    type="checkbox"
                    name="rentalGuarantees"
                    value={key}
                    defaultChecked={(profile?.rentalRequirements?.acceptedGuarantees ?? []).includes(key)}
                    className="h-3.5 w-3.5 accent-sand-300"
                  />
                  {t(`rentals.${key}` as never)}
                </label>
              ))}
            </div>
            <div className="mt-3">
              <TagInput
                name="rentalGuaranteesExtra"
                initial={(profile?.rentalRequirements?.acceptedGuarantees ?? []).filter(
                  (g) =>
                    !getQualificationSchema(
                      profile?.market ?? null,
                    ).rental.suggestedGuarantees.includes(g),
                )}
                placeholder={t('rentals.guaranteesExtra')}
                addLabel={t('field.areasServedAdd')}
                removeLabel={t('field.areasServedRemove')}
                ariaLabel={t('rentals.guaranteesExtra')}
              />
            </div>
          </div>
        </Group>

        <Group>
          <label htmlFor="rentalPets" className="block">
            <span className={`block ${APP_EYEBROW} text-neutral-400`}>
              {t('rentals.pets')}
            </span>
            <Select
              name="rentalPets"
              id="rentalPets"
              defaultValue={
                profile?.rentalRequirements?.petsAllowed == null
                  ? ''
                  : profile.rentalRequirements.petsAllowed
                    ? 'yes'
                    : 'no'
              }
              className="mt-1.5 max-w-[180px]"
            >
              <option value="">{t('rentals.petsUnset')}</option>
              <option value="yes">{t('rentals.petsYes')}</option>
              <option value="no">{t('rentals.petsNo')}</option>
            </Select>
          </label>
        </Group>

        <Group>
          <Field
            label={t('rentals.otherConditions')}
            hint={t('rentals.otherConditionsHint')}
            htmlFor="rentalOtherConditions"
          >
            <textarea
              id="rentalOtherConditions"
              name="rentalOtherConditions"
              maxLength={500}
              rows={3}
              defaultValue={profile?.rentalRequirements?.otherConditions ?? ''}
              className={inputCls}
            />
          </Field>
        </Group>

          <Group label={t('knowledge.title')}>
            <p className="max-w-[60ch] text-sm leading-relaxed text-neutral-400">
              {t('knowledge.subtitle')}
            </p>
            <HelpLink
              locale={locale}
              slug='how-the-ai-escalates'
              label={tHelp('learnMore')}
              className="mt-3"
            />
          </Group>
          <Group label={t('knowledge.label')}>
            <Field
              label={t('knowledge.label')}
              hint={t('knowledge.hint')}
              htmlFor="agentKnowledge"
            >
              <textarea
                id="agentKnowledge"
                name="agentKnowledge"
                rows={8}
                defaultValue={knowledgeEntries.join('\n')}
                placeholder={t('knowledge.placeholder')}
                className={inputCls}
              />
            </Field>
            {/* One Group child so the panel's space-y-6 doesn't tear the
                counter away from the line that explains it. */}
            <div className="text-xs leading-relaxed tabular-nums text-neutral-400">
              <p>{knowledgeCounter}</p>
              {knowledgeAllowance.shared && (
                <p className="mt-1">
                  {t('knowledge.teamPoolHint', {
                    used: knowledgeAllowance.othersUsed,
                    max: knowledgeAllowance.workspaceCap,
                  })}
                </p>
              )}
            </div>
          </Group>

          <Group label={t('ai.title')}>
            <p className="max-w-[60ch] text-sm leading-relaxed text-neutral-400">
              {t('ai.subtitle')}
            </p>
          </Group>

          <Group>
            <Field label={t('ai.name')} hint={t('ai.nameHint')} htmlFor="aiName">
              <input
                id="aiName"
                name="aiName"
                type="text"
                maxLength={40}
                placeholder={t('ai.namePlaceholder')}
                defaultValue={profile?.aiName ?? ''}
                className={inputCls}
              />
            </Field>
            <Field label={t('ai.tone')} hint={t('ai.toneHint')} htmlFor="aiTone">
              <Select
                wrapperClassName="w-full md:w-64"
                id="aiTone"
                name="aiTone"
                defaultValue={profile?.aiTone ?? ''}
                className={selectCls}
              >
                <option value="">{t('ai.toneDefault')}</option>
                <option value="warm">{t('ai.toneWarm')}</option>
                <option value="direct">{t('ai.toneDirect')}</option>
                <option value="formal">{t('ai.toneFormal')}</option>
              </Select>
            </Field>
            <Field
              label={t('ai.autonomy')}
              hint={t('ai.autonomyHint')}
              htmlFor="autonomyLevel"
            >
              <Select
                wrapperClassName="w-full md:w-64"
                id="autonomyLevel"
                name="autonomyLevel"
                defaultValue={profile?.autonomyLevel === 'suggest' ? 'suggest' : 'auto'}
                className={selectCls}
              >
                <option value="auto">{t('ai.autonomyAuto')}</option>
                <option value="suggest">{t('ai.autonomySuggest')}</option>
              </Select>
            </Field>
          </Group>

          <Group label={t('ai.qualification')}>
            <p className="max-w-[60ch] text-sm leading-relaxed text-neutral-400">
              {t('ai.qualificationHint')}
            </p>
            <div className="mt-3 space-y-2">
              {mergeQualificationQuestions(
                profile?.market ?? null,
                profile?.qualificationQuestions ?? null,
              ).map((question) => (
                <div key={question.key} className="flex items-center gap-2">
                  {/* The label box, not the 16px glyph, is the tap target. */}
                  <label className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center">
                    <input
                      type="checkbox"
                      name="qualificationEnabled"
                      value={question.key}
                      defaultChecked={question.enabled}
                      className="h-4 w-4 accent-sand-300"
                      aria-label={`${t('ai.questionAsk')}: ${shownWording(question, profile?.market ?? null, locale)}`}
                    />
                  </label>
                  <input
                    type="text"
                    name={`qualificationLabel:${question.key}`}
                    maxLength={160}
                    defaultValue={shownWording(question, profile?.market ?? null, locale)}
                    aria-label={t('ai.questionWording')}
                    className={inputCls}
                  />
                </div>
              ))}
            </div>
          </Group>

        </SettingsTabPanel>

        <SettingsTabPanel value="brand">
        <Group label={t('section.brand')} first>
          <LogoUploader
            initialUrl={logoUrl}
            labels={{
              label: t('field.brandLogo'),
              hint: t('field.brandLogoHint'),
              pick: t('logoPick'),
              uploading: t('logoUploading'),
              remove: t('logoRemove'),
              alt: t('logoAlt'),
              uploadError: t('uploadError'),
              saveError: t('saveError'),
            }}
          />
          <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
            <ColorField
              name="palettePrimary"
              label={t('field.palettePrimary')}
              defaultValue={palette?.primary ?? '#d6b062'}
            />
            <ColorField
              name="paletteAccent"
              label={t('field.paletteAccent')}
              defaultValue={palette?.accent ?? '#bf9442'}
            />
            <ColorField
              name="paletteBackground"
              label={t('field.paletteBackground')}
              defaultValue={palette?.background ?? '#0C0B0A'}
            />
            <ColorField
              name="paletteText"
              label={t('field.paletteText')}
              defaultValue={palette?.text ?? '#fafafa'}
            />
          </div>
          <label className="block">
            <span className={`${APP_EYEBROW} text-sand-200`}>
              {t('field.closingCardStyle')}
            </span>
            <Select
              wrapperClassName="mt-2"
              name="closingCardTemplate"
              defaultValue={profile?.closingCardTemplate ?? 'minimal-dark'}
              className={selectCls}
            >
              <option value="minimal-dark">{t('closingCardTemplate.minimalDark')}</option>
              <option value="gradient">{t('closingCardTemplate.gradient')}</option>
              <option value="editorial">{t('closingCardTemplate.editorial')}</option>
              <option value="bold">{t('closingCardTemplate.bold')}</option>
            </Select>
          </label>
        </Group>
        </SettingsTabPanel>

        <ActiveTabField />
        <SettingsSaveBar formTabs={formTabs}>
          <SubmitButton
            pendingLabel={tCommon('saving')}
            className={APP_BTN_PRIMARY}
          >
            {t('saveProfile')}
          </SubmitButton>
        </SettingsSaveBar>
      </SaveForm>

      {voiceEnabled && (
        <SettingsTabPanel value="ai">
          <Group label={t('section.voice')}>
            <VoiceUpload
              initialSummary={profile?.toneSummary ?? null}
              featureEnabled
              labels={{
                label: t('voice.label'),
                hint: t('voice.hint'),
                pick: t('voice.pick'),
                uploading: t('voice.uploading'),
                processing: t('voice.processing'),
                summaryLabel: t('voice.summaryLabel'),
                summaryEmpty: t('voice.summaryEmpty'),
                disabled: t('voice.disabled'),
                errors: {
                  tooLarge: t('voice.errors.tooLarge'),
                  unsupportedType: t('voice.errors.unsupportedType'),
                  uploadFailed: t('voice.errors.uploadFailed'),
                  processFailed: t('voice.errors.processFailed'),
                  featureDisabled: t('voice.errors.featureDisabled'),
                },
              }}
            />
          </Group>
        </SettingsTabPanel>
      )}

      {userIsAdmin && (
        <SettingsTabPanel value="integrations">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-display text-xl font-medium text-neutral-50">
                {t('integrations.title')}
              </h2>
              <p className="mt-1 text-sm text-neutral-400">
                {t('integrations.tabHint')}
              </p>
            </div>
            <Link
              href={`/${locale}/app/settings/integrations`}
              className={`${APP_BTN_SECONDARY} min-h-9 px-3.5 py-1.5 text-xs`}
            >
              {t('integrations.openFullView')}
              <ArrowRight size={14} aria-hidden="true" />
            </Link>
          </div>
          <IntegrationsHub />
        </SettingsTabPanel>
      )}

      <SettingsTabPanel value="account">
        <div className="space-y-8">
          <CalendarConnect
            configured={calendarConfigured}
            connection={calendarConnection ?? null}
            banner={
              sp.calendar === 'connected'
                ? 'connected'
                : sp.calendar === 'error'
                  ? 'error'
                  : null
            }
          />

          <Group label={t('dataExport.sectionLabel')} first>
            <div className={APP_CARD}>
              <p className="text-sm leading-relaxed text-neutral-300">
                {t('dataExport.description')}
              </p>
              <div className="mt-4">
                <ExportDataModal
                  labels={{
                    triggerCta: t('dataExport.triggerCta'),
                    title: t('dataExport.title'),
                    body: t('dataExport.body'),
                    formatLabel: t('dataExport.formatLabel'),
                    formatJson: t('dataExport.formatJson'),
                    formatCsv: t('dataExport.formatCsv'),
                    download: t('dataExport.download'),
                    preparing: t('dataExport.preparing'),
                    cancel: tCommon('cancel'),
                    errorLabel: t('dataExport.errorLabel'),
                    downloaded: t('dataExport.downloaded'),
                    close: t('dataExport.close'),
                    csvTwoFilesNote: t('dataExport.csvTwoFilesNote'),
                  }}
                />
              </div>
            </div>
          </Group>

          {userIsAdmin && <AdminInvitesPanel locale={locale} />}

          <DangerZone
            email={user.email}
            locale={locale}
            labels={{
              sectionLabel: t('dangerZone.sectionLabel'),
              title: t('dangerZone.title'),
              description: t('dangerZone.description'),
              openButton: t('dangerZone.openButton'),
              modalTitle: t('dangerZone.modalTitle'),
              modalBody: t('dangerZone.modalBody'),
              confirmHint: t('dangerZone.confirmHint', {
                phrase: `DELETE ${user.email}`,
              }),
              confirmPlaceholder: t('dangerZone.confirmPlaceholder'),
              cancel: t('dangerZone.cancel'),
              confirmButton: t('dangerZone.confirmButton'),
              deleting: t('dangerZone.deleting'),
              errorBusy: t('dangerZone.errorBusy'),
              errorOwnsTeam: t('dangerZone.errorOwnsTeam'),
              errorLastAdmin: t('dangerZone.errorLastAdmin'),
              errorGeneric: t('dangerZone.errorGeneric'),
            }}
          />
        </div>
      </SettingsTabPanel>
      </SettingsTabs>
    </section>
  );
}

const inputCls = APP_INPUT;

/**
 * A labelled group of fields inside a tab panel. Replaces the old two-column
 * <Section> (which wasted a 200px label rail and the entire right half of the
 * viewport). `first` drops the top divider/spacing for the first group in a
 * panel.
 */
function Group({
  label,
  children,
  first = false,
}: {
  label?: string;
  children: React.ReactNode;
  first?: boolean;
}) {
  return (
    <div className={first ? '' : 'mt-10 border-t border-white/[0.06] pt-9'}>
      {label && (
        <h2 className={`${APP_EYEBROW} text-sand-200`}>
          {label}
        </h2>
      )}
      <div className={label ? 'mt-6 space-y-6' : 'space-y-6'}>{children}</div>
    </div>
  );
}

function Field({
  label,
  hint,
  htmlFor,
  children,
}: {
  label: string;
  hint?: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <label htmlFor={htmlFor} className="block">
      <span className={`block ${APP_EYEBROW} text-neutral-400`}>
        {label}
      </span>
      <span className="mt-1.5 block">{children}</span>
      {hint && (
        <span className="mt-1.5 block text-xs leading-relaxed text-neutral-400">
          {hint}
        </span>
      )}
    </label>
  );
}

function ColorField({
  name,
  label,
  defaultValue,
}: {
  name: string;
  label: string;
  defaultValue: string;
}) {
  return (
    <label className="block">
      <span className={`block ${APP_EYEBROW} text-neutral-400`}>
        {label}
      </span>
      <span className="mt-1.5 flex items-center gap-2">
        <input
          type="color"
          name={name}
          defaultValue={defaultValue}
          className="h-8 w-9 cursor-pointer rounded-md border border-white/10 bg-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
          aria-label={label}
        />
        <span className="font-mono text-xs text-neutral-400">
          {defaultValue}
        </span>
      </span>
    </label>
  );
}

function PublicUrlPreview({
  label,
  empty,
  slug,
  locale,
  copyLabel,
  copiedLabel,
  errorLabel,
}: {
  label: string;
  empty: string;
  slug: string | null;
  locale: string;
  copyLabel: string;
  copiedLabel: string;
  errorLabel?: string;
}) {
  return (
    <div className={APP_PANEL}>
      <div className={`${APP_EYEBROW} text-neutral-400`}>
        {label}
      </div>
      <div className="mt-1 flex flex-wrap items-center justify-between gap-2 font-mono text-xs text-neutral-300">
        {slug ? (
          <>
            <Link
              href={`/${locale}/u/${slug}`}
              className="underline decoration-white/15 underline-offset-[5px] hover:text-sand-200"
            >
              {publicProfileUrlDisplay(slug)}
            </Link>
            <CopyLink
              value={publicProfileUrlAbsolute(slug)}
              copyLabel={copyLabel}
              copiedLabel={copiedLabel}
              errorLabel={errorLabel}
            />
          </>
        ) : (
          <span className="text-neutral-400">{empty}</span>
        )}
      </div>
    </div>
  );
}
