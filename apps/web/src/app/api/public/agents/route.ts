import { NextResponse } from 'next/server';
import { isLocale } from '@reeltor/i18n';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import {
  isPublicAiDiscoveryEnabled,
  PUBLIC_DISCOVERY_CORS_HEADERS,
} from '@/lib/ai-discovery-gate';
import { loadPublicAgents } from '@/lib/public-catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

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
  const rawLocale = url.searchParams.get('locale');
  const locale = rawLocale && isLocale(rawLocale) ? rawLocale : undefined;
  const rawLimit = Number(url.searchParams.get('limit') ?? '50');
  const limit = Number.isFinite(rawLimit) ? rawLimit : 50;

  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = instance.appUrl || env.APP_URL;

  const agents = await loadPublicAgents({ baseUrl, locale, limit });

  return NextResponse.json(
    {
      brand: instance.companyName || instance.productName || 'Realtor',
      count: agents.length,
      agents,
    },
    {
      status: 200,
      headers: {
        'cache-control': 'public, max-age=120, s-maxage=120',
        ...PUBLIC_DISCOVERY_CORS_HEADERS,
      },
    },
  );
}
