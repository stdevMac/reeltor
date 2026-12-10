import { NextResponse } from 'next/server';
import { isLocale } from '@reeltor/i18n';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import {
  isPublicAiDiscoveryEnabled,
  PUBLIC_DISCOVERY_CORS_HEADERS,
} from '@/lib/ai-discovery-gate';
import { loadPublicListings } from '@/lib/public-catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function parseNum(raw: string | null): number | undefined {
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: PUBLIC_DISCOVERY_CORS_HEADERS,
  });
}

export async function GET(req: Request) {
  if (!(await isPublicAiDiscoveryEnabled())) {
    return NextResponse.json({ error: 'public_ai_discovery_disabled' }, { status: 404 });
  }

  const url = new URL(req.url);
  const sp = url.searchParams;
  const rawLocale = sp.get('locale');
  const locale = rawLocale && isLocale(rawLocale) ? rawLocale : undefined;

  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = instance.appUrl || env.APP_URL;

  const result = await loadPublicListings({
    baseUrl,
    locale,
    filters: {
      query: sp.get('q') ?? sp.get('query') ?? undefined,
      city: sp.get('city') ?? undefined,
      neighborhood: sp.get('neighborhood') ?? undefined,
      operationType: sp.get('operation') ?? sp.get('operationType') ?? undefined,
      propertyType: sp.get('propertyType') ?? undefined,
      agentSlug: sp.get('agent') ?? sp.get('agentSlug') ?? undefined,
      currency: sp.get('currency') ?? undefined,
      minPrice: parseNum(sp.get('minPrice')),
      maxPrice: parseNum(sp.get('maxPrice')),
      minBeds: parseNum(sp.get('minBeds')),
      minBaths: parseNum(sp.get('minBaths')),
      minM2: parseNum(sp.get('minM2')),
      acceptsViewings:
        sp.get('acceptsViewings') === 'true' ? true : undefined,
      limit: parseNum(sp.get('limit')),
      offset: parseNum(sp.get('offset')),
    },
  });

  return NextResponse.json(
    {
      brand: instance.companyName || instance.productName || 'Realtor',
      total: result.total,
      count: result.items.length,
      listings: result.items,
    },
    {
      status: 200,
      headers: {
        'cache-control': 'public, max-age=60, s-maxage=60',
        ...PUBLIC_DISCOVERY_CORS_HEADERS,
      },
    },
  );
}
