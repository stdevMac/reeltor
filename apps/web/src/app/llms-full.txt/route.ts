// apps/web/src/app/llms-full.txt/route.ts
import type { NextRequest } from 'next/server';
import { getSettings } from '@reeltor/db';
import { buildLlmsFullTxt } from '@/lib/llms-txt';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { loadPublicAgents, loadPublicListings } from '@/lib/public-catalog';

export const dynamic = 'force-dynamic';

export async function GET(_req: NextRequest) {
  const [instance, seoSettings] = await Promise.all([
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
    getSettings(['PUBLIC_AI_DISCOVERY_ENABLED']).catch(
      () => ({} as Record<string, string | undefined>),
    ),
  ]);
  const baseUrl = instance.appUrl || env.APP_URL;
  const brand = instance.companyName || instance.productName || 'Realtor';
  const publicAiDiscovery =
    (seoSettings.PUBLIC_AI_DISCOVERY_ENABLED ?? 'true').trim().toLowerCase() !== 'false';

  const [agents, listingsResult] = await Promise.all([
    loadPublicAgents({ baseUrl, limit: 50 }).catch(() => []),
    loadPublicListings({ baseUrl, filters: { limit: 100 } }).catch(() => ({
      items: [],
      total: 0,
    })),
  ]);

  return new Response(
    buildLlmsFullTxt({
      baseUrl,
      brand,
      agents,
      listings: listingsResult.items,
      publicAiDiscovery,
    }),
    {
      headers: {
        'content-type': 'text/markdown; charset=utf-8',
        'cache-control': 'public, max-age=300, s-maxage=300',
      },
    },
  );
}
