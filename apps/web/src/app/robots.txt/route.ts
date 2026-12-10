// apps/web/src/app/robots.txt/route.ts
import type { NextRequest } from 'next/server';
import { buildRobotsTxt, type AiCrawlerPolicy } from '@/lib/robots-txt';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import { getSettings } from '@reeltor/db';

// Rendered at request time for the same reason sitemap.ts is: as a static
// route this was prerendered inside the Docker build, where APP_URL falls back
// to http://localhost:3000, and with no revalidate the localhost Sitemap line
// could never self-heal.
export const dynamic = 'force-dynamic';

function parseAiPolicy(raw: string | undefined): AiCrawlerPolicy {
  const v = raw?.trim().toLowerCase();
  if (v === 'search-only' || v === 'block') return v;
  return 'allow';
}

export async function GET(_req: NextRequest) {
  const [instance, seoSettings] = await Promise.all([
    getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG),
    getSettings(['AI_CRAWLERS_POLICY', 'PUBLIC_AI_DISCOVERY_ENABLED']).catch(
      () => ({} as Record<string, string | undefined>),
    ),
  ]);
  const baseUrl = instance.appUrl || env.APP_URL;
  const brand = instance.companyName || instance.productName || 'Realtor';
  const aiPolicy = parseAiPolicy(seoSettings.AI_CRAWLERS_POLICY);
  const publicAiDiscovery =
    (seoSettings.PUBLIC_AI_DISCOVERY_ENABLED ?? 'true').trim().toLowerCase() !== 'false';

  return new Response(
    buildRobotsTxt({ baseUrl, brand, aiPolicy, publicAiDiscovery }),
    {
      headers: {
        'content-type': 'text/plain; charset=utf-8',
        'cache-control': 'public, max-age=300, s-maxage=300',
      },
    },
  );
}
