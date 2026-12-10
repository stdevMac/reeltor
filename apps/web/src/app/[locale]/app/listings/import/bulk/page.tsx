import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { PortalLinkPaste } from '@/components/listings/portal-link-paste';
import { SUPPORTED_IMPORT_PORTALS_DISPLAY } from '@/lib/supported-portals';
import { BulkImportForm } from './_bulk-form';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'bulkImport' });
  return { title: t('title') };
}

export default async function BulkImportPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  setRequestLocale(locale);
  await ensureUser();
  const t = await getTranslations({ locale, namespace: 'bulkImport' });
  const tImport = await getTranslations({
    locale,
    namespace: 'listings.import',
  });

  return (
    <div className="mx-auto w-full max-w-3xl space-y-8 px-4 py-8">
      <header className="space-y-2">
        <h1 className="font-display text-2xl font-semibold tracking-tight text-neutral-50 sm:text-3xl">
          {t('title')}
        </h1>
        <p className="text-sm text-neutral-400">{t('description')}</p>
      </header>

      <BulkImportForm
        locale={locale}
        labels={{
          placeholder: t('placeholder'),
          submit: t('submit'),
          submitting: t('submitting'),
          state: {
            pending: t('state.pending'),
            expanding: t('state.expanding'),
            queued: t('state.queued'),
            failed: t('state.failed'),
          },
          // Raw template — the form fills {queued}/{skipped}/{requested} itself.
          summary: t.raw('summary'),
          itemStatus: {
            queued: t('itemStatus.queued'),
            done: t('itemStatus.done'),
            skipped_cap: t('itemStatus.skipped_cap'),
            skipped_duplicate: t('itemStatus.skipped_duplicate'),
          },
          batchFailure: {
            unsupported_profile_source: t(
              'batchFailure.unsupported_profile_source',
            ),
            unknown: t('batchFailure.unknown'),
          },
          capNotice: t('capNotice'),
          upgradeCta: t('upgradeCta'),
          errors: {
            empty: t('errors.empty'),
            network: t('errors.network'),
            limitExceeded: t('errors.limitExceeded'),
            rateLimited: t('errors.rateLimited'),
            viewerReadOnly: t('errors.viewerReadOnly'),
            failed: t('errors.failed'),
          },
          // Same taxonomy the single-listing paste shows (Task 3).
          reasons: {
            blocked_by_portal: tImport('error.reason.blocked_by_portal'),
            no_listing_data: tImport('error.reason.no_listing_data'),
            listing_gone: tImport('error.reason.listing_gone'),
            timeout: tImport('error.reason.timeout'),
            unsupported_source: tImport('error.reason.unsupported_source'),
            unknown: tImport('error.reason.unknown'),
          },
        }}
      />

      <section className="space-y-3 border-t border-white/[0.08] pt-6">
        <h2 className="text-sm font-medium text-neutral-200">
          {t('singleTitle')}
        </h2>
        {/* The one paste card from Task 5. Never fork it. */}
        <PortalLinkPaste
          locale={locale}
          variant="bare"
          destinationHref={`/${locale}/app/listings/new?importId={id}`}
          labels={{
            title: tImport('title'),
            placeholder: tImport('placeholder'),
            submit: tImport('submit'),
            submitting: tImport('submitting'),
            errors: {
              unsupportedSource: tImport('error.unsupportedSource', {
                portals: SUPPORTED_IMPORT_PORTALS_DISPLAY,
              }),
              network: tImport('error.network'),
              failed: tImport('error.failed'),
              empty: tImport('error.empty'),
              limitExceeded: tImport('error.limitExceeded'),
              upgradeCta: tImport('error.upgradeCta'),
              viewerReadOnly: tImport('error.viewerReadOnly'),
            },
          }}
        />
      </section>
    </div>
  );
}
