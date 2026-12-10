import { NextResponse } from 'next/server';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { buildJsonFeed, loadPublicListings } from '@/lib/public-catalog';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET() {
  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = instance.appUrl || env.APP_URL;
  const brand = instance.companyName || instance.productName || 'Realtor';
  const { items } = await loadPublicListings({
    baseUrl,
    filters: { limit: 50 },
  }).catch(() => ({ items: [], total: 0 }));

  const payload = buildJsonFeed({
    baseUrl,
    brand,
    description: `Latest active real estate listings from ${brand}.`,
    listings: items,
  });

  return NextResponse.json(payload, {
    status: 200,
    headers: {
      'content-type': 'application/feed+json; charset=utf-8',
      'cache-control': 'public, max-age=300, s-maxage=300',
    },
  });
}
