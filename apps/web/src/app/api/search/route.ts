import { NextResponse } from 'next/server';
import { getTranslations, setRequestLocale } from 'next-intl/server';
import { isLocale } from '@reeltor/i18n';
import { ensureUser } from '@/lib/ensure-user';
import { searchWorkspace } from '@/lib/search';
import { checkRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';

const RL_LIMIT = 60;
const RL_WINDOW_S = 60;

/**
 * ⌘K content search (R11). Returns palette-ready items (label + href +
 * a localized kind hint) for listings and buyer threads matching `q`,
 * scoped to the signed-in user. The palette appends these to its nav
 * destinations so the command bar can jump to actual content, not just
 * pages.
 */
export async function GET(req: Request): Promise<NextResponse> {
  const url = new URL(req.url);
  const q = url.searchParams.get('q') ?? '';
  const localeParam = url.searchParams.get('locale') ?? 'es-AR';
  const locale = isLocale(localeParam) ? localeParam : 'es-AR';
  setRequestLocale(locale);

  let userId: string;
  try {
    const user = await ensureUser();
    userId = user.id;
  } catch {
    return NextResponse.json({ items: [] }, { status: 401 });
  }

  const rl = await checkRateLimit(`search:${userId}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  const hits = await searchWorkspace(userId, q);
  const tNav = await getTranslations({ locale, namespace: 'nav' });

  const items = hits.map((h) =>
    h.kind === 'listing'
      ? {
          id: `listing:${h.id}`,
          label: h.label,
          href: h.own
            ? `/${locale}/app/listings/${h.id}`
            : `/${locale}/app/listings/company/${h.id}`,
          hint: tNav('listings'),
        }
      : {
          id: `conversation:${h.id}`,
          label: h.label,
          href: `/${locale}/app/inbox/${h.id}`,
          hint: tNav('inbox'),
        },
  );

  return NextResponse.json({ items });
}
