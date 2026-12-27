import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { importLeadsAction } from './_actions';
import { APP_BTN_PRIMARY, APP_CARD, APP_EYEBROW } from '@/components/app-chrome';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: 'leads' });
  return { title: t('import.title') };
}

export default async function LeadImportPage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string }>;
  searchParams?: Promise<{
    created?: string;
    merged?: string;
    skipped?: string;
    error?: string;
  }>;
}) {
  const { locale } = await params;
  const sp = searchParams ? await searchParams : {};
  setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: 'leads' });
  await ensureUser();
  try {
    await assertNotViewer();
  } catch (err) {
    // A read-only teammate following the link gets the list, not an error page.
    if (err instanceof ViewerReadOnlyError) redirect(`/${locale}/app/leads`);
    throw err;
  }

  const action = async (formData: FormData) => {
    'use server';
    const result = await importLeadsAction(locale, formData);
    if (!result.ok) {
      redirect(`/${locale}/app/leads/import?error=${result.error}`);
    }
    redirect(
      `/${locale}/app/leads/import?created=${result.created}&merged=${result.mergedIntoExisting}&skipped=${result.skipped}`,
    );
  };

  const created = sp.created != null ? Number(sp.created) : null;
  const merged = sp.merged != null ? Number(sp.merged) : null;
  const skipped = sp.skipped != null ? Number(sp.skipped) : null;
  const showResult = created != null && !Number.isNaN(created);
  const importError =
    sp.error === 'missing_file'
      ? t('import.missingFile')
      : sp.error === 'file_too_large'
        ? t('import.fileTooLarge')
        : null;

  return (
    <section className="mx-auto max-w-[640px]">
      <Link
        href={`/${locale}/app/leads`}
        className="-my-2 inline-flex min-h-9 items-center rounded-lg text-xs font-medium text-neutral-400 transition-colors duration-150 ease-out hover:text-sand-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40"
      >
        {t('detail.backToLeads')}
      </Link>
      <h1 className="mt-4 font-display text-3xl font-semibold leading-tight tracking-tight text-neutral-50">
        {t('import.title')}
      </h1>
      <p className="mt-2 text-sm text-neutral-400">{t('import.subtitle')}</p>

      {importError && (
        <div
          role="alert"
          className="mt-6 rounded-xl border border-rose-400/25 bg-rose-400/[0.06] px-4 py-3 text-sm text-rose-100"
        >
          {importError}
        </div>
      )}

      {showResult && (
        <div
          role="status"
          className="mt-6 rounded-xl border border-emerald-400/25 bg-emerald-400/[0.06] px-4 py-3 text-sm tabular-nums text-neutral-200"
          data-testid="import-result"
        >
          {t('import.result', {
            created: created ?? 0,
            merged: merged ?? 0,
            skipped: skipped ?? 0,
          })}
        </div>
      )}

      <form
        action={action}
        className={`mt-8 space-y-4 ${APP_CARD}`}
        data-testid="lead-import-form"
      >
        <label className="flex flex-col gap-2">
          <span className={`${APP_EYEBROW} text-neutral-400`}>
            {t('import.fileLabel')}
          </span>
          <input
            type="file"
            name="file"
            accept=".csv,.vcf,text/csv,text/vcard,text/x-vcard"
            required
            className="text-sm text-neutral-200 file:mr-3 file:rounded-lg file:border-0 file:bg-sand-200 file:px-3 file:py-1.5 file:text-xs file:font-medium file:text-neutral-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sand-300/40 rounded-lg"
          />
        </label>
        <p className="text-xs text-neutral-400">{t('import.hint')}</p>
        <button
          type="submit"
          className={APP_BTN_PRIMARY}
        >
          {t('import.submit')}
        </button>
      </form>
    </section>
  );
}
