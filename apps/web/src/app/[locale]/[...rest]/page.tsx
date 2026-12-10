import { notFound } from 'next/navigation';

// L18 — Catch-all for any URL under /[locale] that matches no real segment
// (e.g. /en/this-does-not-exist). Without this, Next falls through to its
// unstyled framework default 404. Calling notFound() here routes the request
// into the branded, locale-aware [locale]/not-found.tsx boundary instead.
// Catch-all routes are the lowest-priority match, so this never shadows a
// real page or nested segment.
export default async function LocaleCatchAll({
  params,
}: {
  params: Promise<{ locale: string; rest: string[] }>;
}) {
  await params;
  notFound();
}
