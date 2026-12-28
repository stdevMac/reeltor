import Link from 'next/link';
import {
  ArrowLeft,
  CaretRight,
  Check,
  Warning,
} from '@phosphor-icons/react/dist/ssr';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import type { Listing } from '@reeltor/db';
import { ListingForm } from '../_form';
import { createListingAction } from '../_actions';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { loadImportForCurrentWorkspace } from '@/lib/listing-import';
import { ImportFromUrlField } from './_import-field';
import { ImportFromFlyer } from './_import-flyer';
import { ImportFromText } from './_import-text';
import { ImportMethodTabs } from './_import-tabs';
import { ImportPhotos } from './_import-photos';
import { ImportPhotosWait } from '../_import-photos-wait';
import { ImportStatus } from './_import-status';
import { getAgentProfileByUserId, MARKET_CODES } from '@reeltor/listings';
import { feeLabels } from '@/lib/fee-labels';
import { saveErrors } from '../_save-errors';
import type { MarketCode } from '@reeltor/listings';
import { importPayloadToFormSeed } from './_import-seed';
import {
  countActiveListings,
  listingCapDecision,
} from '@/lib/listing-cap';
import { SUPPORTED_IMPORT_PORTALS_DISPLAY } from '@/lib/supported-portals';
import { HelpLink } from '@/components/help-link';
import { APP_CARD, APP_EYEBROW } from '@/components/app-chrome';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'listings' });
  return { title: t('newAction') };
}

export default async function NewListingPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams: Promise<{
    importId?: string;
    importError?: string;
    tab?: string;
  }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  const sp = await searchParams;
  const tCommon = await getTranslations({ locale, namespace: 'common' });
  const tListings = await getTranslations({ locale, namespace: 'listings' });
  const tListingsNew = await getTranslations({ locale, namespace: 'listingsNew' });
  const tHelp = await getTranslations({ locale, namespace: 'help' });
  // tPhotos uses the top-level 'listings' namespace — next-intl doesn't
  // resolve deeply nested dot-separated namespaces reliably.
  const action = createListingAction.bind(null, locale, sp.importId ?? null);

  // Fetch workspace market default for the form selector
  let workspaceMarket: MarketCode | null = null;
  try {
    const user = await ensureUser();
    const profile = await getAgentProfileByUserId(user.id);
    workspaceMarket = (profile?.market as MarketCode | null) ?? null;
  } catch {
    // not fatal — form will fall back to 'US'
  }

  // Track 05 — pre-fill from listing_imports row if ?importId is set.
  // Ownership-checked inside loadImportForUser; an importId that doesn't
  // belong to the caller is silently treated as no-import (don't leak
  // existence). Only succeeded imports pre-fill — failed/pending rows
  // surface as importError in the URL via the paste-field component.
  let defaultValues: (Partial<Listing> & { title?: string | null }) | null = null;
  let importStatus: 'succeeded' | 'failed' | 'pending' | null = null;
  let importPhotoStatus: string | null = null;
  let importFailureCode: string | null = null;
  let importedText = false;
  let importedNoPhotos = false;
  let importedFromImage = false;
  // The workspace already holds its plan's full active inventory, so the import
  // is seeded as a draft rather than bouncing off the cap gate on submit.
  let atListingCap = false;
  if (sp.importId) {
    try {
      const user = await ensureUser();
      const row = await loadImportForCurrentWorkspace(sp.importId, user.id);
      if (row) {
        importStatus =
          row.status === 'succeeded' ||
          row.status === 'failed' ||
          row.status === 'pending'
            ? row.status
            : null;
        const payload = row.payload as {
          photoStatus?: string;
          photos?: unknown[];
          failureCode?: string;
          source?: string;
        } | null;
        importFailureCode = payload?.failureCode ?? null;
        importPhotoStatus = payload?.photoStatus ?? null;
        // A URL scrape can "succeed" with zero extracted photos (anti-bot pages,
        // markup changes). Exclude text-paste imports,
        // because pasted text naturally carries 0 photos.
        importedNoPhotos =
          row.status === 'succeeded' &&
          payload?.source !== 'paste_text' &&
          (payload?.photos?.length ?? 0) === 0;
        importedText = payload?.source === 'paste_text';
        importedFromImage = row.sourceKind === 'image';
        if (row.status === 'succeeded') {
          const used = await countActiveListings(user.id);
          atListingCap = !listingCapDecision(used, 'active').allowed;
          defaultValues = importPayloadToFormSeed(row.payload, {
            atListingCap,
            workspaceMarket,
            locale,
          });
        }
      }
    } catch {
      // ensureUser can throw if the session is gone; fall through to the
      // default form. The user will be bounced to sign-in by middleware
      // on the next interaction.
    }
  }

  // Opened once an import has filled it, for the agent to review.
  const formOpen = Boolean(defaultValues);

  const importReasonLabels: Record<string, string> & { unknown: string } = {
    blocked_by_portal: tListings('import.error.reason.blocked_by_portal'),
    no_listing_data: tListings('import.error.reason.no_listing_data'),
    listing_gone: tListings('import.error.reason.listing_gone'),
    timeout: tListings('import.error.reason.timeout'),
    unsupported_source: tListings('import.error.reason.unsupported_source'),
    unknown: tListings('import.error.reason.unknown'),
  };

  const listingFormLabels = {
    title: tListings('field.title'),
    status: tListings('statusLabel'),
    fields: {
      addressFull: tListings('field.addressFull'),
      addressPublicPart: tListings('field.addressPublicPart'),
      priceCents: tListings('field.priceCents'),
      monthlyRent: tListings('field.monthlyRent'),
      monthlyRentHint: tListings('field.monthlyRentHint'),
      currency: tListings('field.currency'),
      market: tListings('field.market'),
      beds: tListings('field.beds'),
      baths: tListings('field.baths'),
      m2: tListings('field.m2'),
      m2Covered: tListings('field.m2Covered'),
      propertyType: tListings('field.propertyType'),
      neighborhood: tListings('field.neighborhood'),
      parkingSpots: tListings('field.parkingSpots'),
      floor: tListings('field.floor'),
      age: tListings('field.age'),
      orientation: tListings('field.orientation'),
      disposition: tListings('field.disposition'),
      operationType: tListings('operationType.label'),
      descriptionLong: tListings('field.descriptionLong'),
      notes: tListings('field.notes'),
    },
    fees: feeLabels(tListings),
    errors: saveErrors(tListingsNew),
    perMonth: tListings('perMonth'),
    perYear: tListings('perYear'),
    // L2: build the dict over ALL markets so the form never falls back to a
    // raw code. (Labels exist for every code in `listings.marketOptions.*`.)
    marketOptions: Object.fromEntries(
      MARKET_CODES.map((m) => [m, tListings(`marketOptions.${m}`)]),
    ),
    coordsHint: tListings('coordsHint'),
    locationPicker: {
      coords: tListings('locationPicker.coords'),
      lat: tListings('locationPicker.lat'),
      lng: tListings('locationPicker.lng'),
      locate: tListings('locationPicker.locate'),
      locating: tListings('locationPicker.locating'),
      mapHint: tListings('locationPicker.mapHint'),
      clearPin: tListings('locationPicker.clearPin'),
      advanced: tListings('locationPicker.advanced'),
      notFound: tListings('locationPicker.notFound'),
      geoError: tListings('locationPicker.geoError'),
      noPin: tListings('locationPicker.noPin'),
    },
    placeholders: {
      title: tListings('placeholder.title'),
      addressFull: tListings('placeholder.addressFull'),
      addressPublicPart: tListings('placeholder.addressPublicPart'),
      priceCents: tListings('placeholder.priceCents'),
      beds: tListings('placeholder.beds'),
      baths: tListings('placeholder.baths'),
      m2: tListings('placeholder.m2'),
      neighborhood: tListings('placeholder.neighborhood'),
      floor: tListings('placeholder.floor'),
      age: tListings('placeholder.age'),
      orientation: tListings('placeholder.orientation'),
      disposition: tListings('placeholder.disposition'),
      descriptionLong: tListings('placeholder.descriptionLong'),
      notes: tListings('placeholder.notes'),
    },
    sections: {
      basics: tListings('section.basics'),
      details: tListings('section.details'),
      moreDetails: tListings('section.moreDetails'),
      amenities: tListings('section.amenities'),
      photos: tListings('section.photos'),
      narrative: tListings('section.narrative'),
    },
    required: tListings('required'),
    publicPrivateHint: tListings('publicPrivateHint'),
    titleHint: tListings('titleHint'),
    statusOptions: {
      draft: tListings('status.draft'),
      active: tListings('status.active'),
      pending: tListings('status.pending'),
      sold: tListings('status.sold'),
      rented: tListings('status.rented'),
      held: tListings('status.held'),
    },
    operationTypeOptions: {
      sale: tListings('operationType.sale'),
      rent: tListings('operationType.rent'),
      temporary: tListings('operationType.temporary'),
    },
    propertyTypeOptions: {
      apartment: tListings('propertyTypeOptions.apartment'),
      house: tListings('propertyTypeOptions.house'),
      ph: tListings('propertyTypeOptions.ph'),
      land: tListings('propertyTypeOptions.land'),
      office: tListings('propertyTypeOptions.office'),
      commercial: tListings('propertyTypeOptions.commercial'),
      warehouse: tListings('propertyTypeOptions.warehouse'),
    },
    amenityLabels: {
      pool: tListings('amenity.pool'),
      gym: tListings('amenity.gym'),
      balcony: tListings('amenity.balcony'),
      elevator: tListings('amenity.elevator'),
      laundry: tListings('amenity.laundry'),
      security: tListings('amenity.security'),
      storage: tListings('amenity.storage'),
      rooftop: tListings('amenity.rooftop'),
      terrace: tListings('amenity.terrace'),
      patio: tListings('amenity.patio'),
      bbq: tListings('amenity.bbq'),
      garden: tListings('amenity.garden'),
      ac: tListings('amenity.ac'),
      heating: tListings('amenity.heating'),
      furnished: tListings('amenity.furnished'),
    },
    amenityAddCustom: tListings('amenity.addCustom'),
    photoUpload: {
      dropHint: tListings('photoUpload.dropHint'),
      uploading: tListings('photoUpload.uploading'),
      remove: tListings('photoUpload.remove'),
      tooLarge: tListings('photoUpload.tooLarge'),
      unsupportedType: tListings('photoUpload.unsupportedType'),
      tooMany: tListings('photoUpload.tooMany'),
      uploadFailed: tListings('photoUpload.uploadFailed'),
    },
    save: tCommon('save'),
    createAndPublish: tListings('createAndPublish'),
    importingPhotos: tListings('import.photos.wait'),
    saveAsDraft: tListings('saveAsDraft'),
    saving: tCommon('saving'),
    cancel: tCommon('cancel'),
  };

  return (
    <ImportPhotosWait>
    <section>
      <Link
        href={`/${locale}/app/listings`}
        className="-my-2 inline-flex min-h-9 items-center gap-1.5 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-neutral-100"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        {tListings('title')}
      </Link>
      <h1 className="mt-5 font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50 sm:text-4xl">
        {tListings('newAction')}
      </h1>
      <p className="mt-3 max-w-[60ch] text-sm leading-relaxed text-neutral-400">
        {tListings('visibilityHint')}
      </p>

      {/* ── Primary card: URL / Paste Text / Flyer import tabs ── */}
      <div className="mt-8">
        <ImportMethodTabs
          initialTab={sp.tab === 'text' ? 'text' : sp.tab === 'flyer' ? 'flyer' : 'url'}
          urlPanel={
            <div className="space-y-3">
              <ImportFromUrlField
                // A finished import starts the field over, with its reason if it failed.
                key={`${sp.importId}-${importStatus}`}
                locale={locale}
                initialError={
                  importStatus === 'failed'
                    ? importReasonLabels[importFailureCode ?? 'unknown'] ??
                      importReasonLabels.unknown
                    : (sp.importError ?? null)
                }
                importStatus={importStatus}
                labels={{
                  title: tListings('import.title'),
                  description: tListings('import.description', {
                    portals: SUPPORTED_IMPORT_PORTALS_DISPLAY,
                  }),
                  placeholder: tListings('import.placeholder'),
                  submit: tListings('import.submit'),
                  submitting: tListings('import.submitting'),
                  successHint: tListings('import.successHint'),
                  nextStepsTitle: tListings('import.nextStepsTitle'),
                  nextSteps: [
                    tListings('import.nextSteps.draft'),
                    tListings('import.nextSteps.review'),
                    tListings('import.nextSteps.publish'),
                  ],
                  errors: {
                    unsupportedSource: tListings('import.error.unsupportedSource', {
                      portals: SUPPORTED_IMPORT_PORTALS_DISPLAY,
                    }),
                    network: tListings('import.error.network'),
                    failed: tListings('import.error.failed'),
                    empty: tListings('import.error.empty'),
                    limitExceeded: tListings('import.error.limitExceeded'),
                    upgradeCta: tListings('import.error.upgradeCta'),
                    viewerReadOnly: tListings('import.error.viewerReadOnly'),
                  },
                }}
              />
              <div className="flex justify-end">
                <HelpLink locale={locale} slug='import-a-listing' label={tHelp('learnMore')} />
              </div>
            </div>
          }
          textPanel={<ImportFromText locale={locale} />}
          flyerPanel={
            <ImportFromFlyer
              locale={locale}
              labels={{
                title: tListings('import.flyer.title'),
                description: tListings('import.flyer.description'),
                submit: tListings('import.flyer.submit'),
                submitting: tListings('import.flyer.submitting'),
                errors: {
                  unsupportedMediaType: tListings('import.flyer.errors.unsupportedMediaType'),
                  tooLarge: tListings('import.flyer.errors.tooLarge'),
                  budgetExhausted: tListings('import.flyer.errors.budgetExhausted'),
                  failed: tListings('import.flyer.errors.failed'),
                  viewerReadOnly: tListings('import.flyer.errors.viewerReadOnly'),
                  notConfigured: tListings('import.flyer.errors.notConfigured'),
                },
              }}
            />
          }
        />
      </div>
      {sp.importId && importStatus === 'pending' && (
        <ImportStatus
          importId={sp.importId}
          label={tListings('import.importing')}
          timeoutLabel={tListings('import.importTimeout')}
          reasonLabels={importReasonLabels}
        />
      )}
      {sp.importId && importStatus === 'succeeded' && importedNoPhotos && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-amber-400/25 bg-amber-900/15 px-4 py-3 text-sm text-amber-200"
        >
          {tListings('import.photos.noneFound')}
        </div>
      )}
      {sp.importId && importStatus === 'succeeded' && importedFromImage && (
        <div
          role="alert"
          className="mt-4 rounded-xl border border-amber-400/25 bg-amber-900/15 px-4 py-3 text-sm text-amber-200"
        >
          {tListings('import.flyer.reviewNotice')}
        </div>
      )}
      {sp.importId && importStatus === 'succeeded' && !importedNoPhotos && !importedText && (
        <div className="mt-4 space-y-2">
          <ImportPhotos
            importId={sp.importId}
            initialPhotoStatus={importPhotoStatus}
            labels={{
              downloading: tListings('import.photos.downloading'),
              done: tListings('import.photos.done'),
              partial: tListings('import.photos.partial'),
              failed: tListings('import.photos.failed'),
              failedHint: tListings('import.photos.failedHint'),
            }}
          />
          {/* Watermark notice — lowest-risk fix: surface a one-line warning
              so the agent knows to review photos before publishing. Full
              watermark removal (crop/inpaint) is a larger effort tracked
              separately. */}
          <div className="flex items-center gap-1.5 text-neutral-500">
            <Warning size={14} weight="fill" aria-hidden="true" className="shrink-0 text-amber-300" />
            <p className={`${APP_EYEBROW} text-neutral-500`}>
              {tListings('import.photos.watermarkWarning')}
            </p>
          </div>
        </div>
      )}

      {/* ── Manual form — collapsible, auto-expanded on prefill or error ── */}
      {/* Anchor for ?importId scroll-to after a successful import */}
      <div id="listing-form" />
      <details
        open={formOpen}
        className="mt-10 group"
      >
        <summary className="flex cursor-pointer list-none items-center gap-3 select-none">
          <div className="h-px flex-1 bg-white/[0.08]" />
          <span className="flex items-center gap-1.5 rounded-lg border border-white/[0.08] bg-surface-elevated px-4 py-1.5 text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:border-white/[0.16] hover:text-neutral-200">
            <CaretRight
              size={12}
              weight="bold"
              aria-hidden="true"
              className="transition-transform duration-150 group-open:rotate-90"
            />
            {tListingsNew('orEnterManually')}
          </span>
          <div className="h-px flex-1 bg-white/[0.08]" />
        </summary>

        {/* Import-success confirmation banner */}
        {defaultValues && (
          <div className="mt-6 space-y-2">
            <div className="flex items-center gap-2 rounded-xl border border-emerald-500/25 bg-emerald-900/20 px-4 py-3 text-sm text-emerald-300">
              <Check size={14} weight="bold" aria-hidden="true" />
              {tListingsNew('importedReviewBelow')}
            </div>
            {atListingCap ? (
              // Seeded as a draft (see _import-seed): saying "status is set to
              // Active" here would contradict the form below.
              <div
                role="alert"
                className="rounded-xl border surface-error px-4 py-3 text-sm"
              >
                {tListingsNew('error.listing_limit_exceeded')}
              </div>
            ) : (
              <div className="rounded-xl border border-sand-300/20 bg-sand-300/[0.04] px-4 py-3 text-sm text-sand-100">
                {tListingsNew('importedAiReadyHint')}
              </div>
            )}
          </div>
        )}

        <div className="mt-6">
          <div className={`mb-6 max-w-[680px] ${APP_CARD} p-4`}>
            <h2 className="font-display text-base font-medium tracking-tight text-neutral-100">
              {tListingsNew('manualIntroTitle')}
            </h2>
            <p className="mt-1 text-xs leading-relaxed text-neutral-400">
              {tListingsNew('manualIntroBody')}
            </p>
          </div>
          <ListingForm
            // An import lands through router.refresh()/replace(), which keeps
            // client state: without a new key the market, currency, operation
            // type, amenities and pin would stay at their pre-import defaults.
            key={importStatus === 'succeeded' ? `import-${sp.importId}` : 'manual'}
            action={action}
            mode="create"
            defaultValues={defaultValues}
            cancelHref={`/${locale}/app/listings`}
            labels={listingFormLabels}
            workspaceMarket={workspaceMarket}
            locale={locale}
          />
        </div>
      </details>
    </section>
    </ImportPhotosWait>
  );
}
