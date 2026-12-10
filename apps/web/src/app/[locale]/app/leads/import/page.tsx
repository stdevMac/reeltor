import Link from 'next/link';
import { redirect } from 'next/navigation';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { ensureUserCached as ensureUser } from '@/lib/ensure-user';
import { assertNotViewer } from '@/lib/org-context';
import { importLeadsAction } from './_actions';
import { APP_EYEBROW } from '@/components/app-chrome';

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
  await assertNotViewer();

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
        className="-my-2 inline-flex min-h-9 items-center font-mono text-[11px] uppercase tracking-[0.16em] text-neutral-400 transition hover:text-sand-200"
      >
        {t('detail.backToLeads')}
      </Link>
      <h1 className="mt-4 font-display text-[34px] font-semibold leading-[1.05] tracking-tighter text-neutral-50">
        {t('import.title')}
      </h1>
      <p className="mt-2 text-[14px] text-neutral-400">{t('import.subtitle')}</p>

      {importError && (
        <div
          role="alert"
          className="mt-6 rounded-2xl border border-rose-400/20 bg-rose-400/[0.06] px-4 py-3 text-[13.5px] text-rose-100"
        >
          {importError}
        </div>
      )}

      {showResult && (
        <div
          role="status"
          className="mt-6 rounded-2xl border border-emerald-400/20 bg-emerald-400/[0.06] px-4 py-3 text-[13.5px] text-neutral-200"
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
        className="mt-8 space-y-4 rounded-[24px] border border-white/[0.06] bg-white/[0.015] p-6"
        data-testid="lead-import-form"
      >
        <label className="flex flex-col gap-2">
          <span className={`${APP_EYEBROW} text-neutral-500`}>
            {t('import.fileLabel')}
          </span>
          <input
            type="file"
            name="file"
            accept=".csv,.vcf,text/csv,text/vcard,text/x-vcard"
            required
            className="text-[13px] text-neutral-200 file:mr-3 file:rounded-full file:border-0 file:bg-sand-200 file:px-3 file:py-1.5 file:text-[12px] file:font-medium file:text-neutral-950"
          />
        </label>
        <p className="text-[12.5px] text-neutral-500">{t('import.hint')}</p>
        <button
          type="submit"
          className="rounded-full bg-sand-200 px-4 py-1.5 text-[12.5px] font-medium text-neutral-950 transition hover:bg-sand-100"
        >
          {t('import.submit')}
        </button>
      </form>
    </section>
  );
}
