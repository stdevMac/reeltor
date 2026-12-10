import { redirect } from 'next/navigation';

/**
 * `/app/listings/import` has no surface of its own — the agency-page importer
 * lives one level down. Without this file the segment falls through to
 * `[id]`, which treats "import" as a listing id.
 */
export default async function ImportIndexPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  redirect(`/${locale}/app/listings/import/bulk`);
}
