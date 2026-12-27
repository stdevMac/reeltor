import { NextResponse } from 'next/server';
import { isLocale } from '@reeltor/i18n';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import {
  isPublicAiDiscoveryEnabled,
  PUBLIC_DISCOVERY_CORS_HEADERS,
} from '@/lib/ai-discovery-gate';
import {
  loadPublicListingBySlug,
  renderListingMarkdown,
} from '@/lib/public-catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: PUBLIC_DISCOVERY_CORS_HEADERS,
  });
}

export async function GET(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  if (!(await isPublicAiDiscoveryEnabled())) {
    return NextResponse.json({ error: 'public_ai_discovery_disabled' }, { status: 404 });
  }

  const { id } = await ctx.params;
  const url = new URL(req.url);
  const rawLocale = url.searchParams.get('locale');
  const locale = rawLocale && isLocale(rawLocale) ? rawLocale : undefined;

  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = instance.appUrl || env.APP_URL;
  const brand = instance.companyName || instance.productName || 'Realtor';

  const listing = await loadPublicListingBySlug({ slug: id, baseUrl, locale });
  if (!listing) {
    return NextResponse.json({ error: 'not_found' }, { status: 404 });
  }

  // Content negotiation: return clean Markdown when AI agents send Accept: text/markdown.
  const accept = req.headers.get('accept') ?? '';
  if (accept.includes('text/markdown') && !accept.includes('application/json')) {
    return new NextResponse(renderListingMarkdown(listing, brand), {
      status: 200,
      headers: {
        'content-type': 'text/markdown; charset=utf-8',
        'cache-control': 'public, max-age=120, s-maxage=120',
        vary: 'Accept',
        ...PUBLIC_DISCOVERY_CORS_HEADERS,
      },
    });
  }

  return NextResponse.json(
    { brand, listing },
    {
      status: 200,
      headers: {
        'cache-control': 'public, max-age=120, s-maxage=120',
        vary: 'Accept',
        ...PUBLIC_DISCOVERY_CORS_HEADERS,
      },
    },
  );
}
