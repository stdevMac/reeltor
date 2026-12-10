import { permanentRedirect } from 'next/navigation';

// /try is retired as a front door. Its scripted engine (sandbox-scenarios.ts)
// lives on as /demo's offline fallback; the public path now 308s to the live
// demo so old inbound links keep working.
export default async function TryPage({
  params,
}: {
  params: Promise<{ locale: string }>;
}) {
  const { locale } = await params;
  permanentRedirect(`/${locale}/demo`);
}
