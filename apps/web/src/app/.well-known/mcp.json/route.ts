import { NextResponse } from 'next/server';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import {
  isPublicAiDiscoveryEnabled,
  PUBLIC_DISCOVERY_CORS_HEADERS,
} from '@/lib/ai-discovery-gate';
import { MCP_PROTOCOL_VERSION, PUBLIC_MCP_TOOLS } from '@/lib/public-mcp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: PUBLIC_DISCOVERY_CORS_HEADERS,
  });
}

export async function GET() {
  if (!(await isPublicAiDiscoveryEnabled())) {
    return NextResponse.json({ error: 'public_ai_discovery_disabled' }, { status: 404 });
  }

  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = (instance.appUrl || env.APP_URL).replace(/\/$/, '');
  const brand = instance.companyName || instance.productName || 'Realtor';

  return NextResponse.json(
    {
      schemaVersion: '1.0',
      name: brand,
      description: `Public read-only real estate property catalog, agent directory, and viewing availability for ${brand}.`,
      protocolVersion: MCP_PROTOCOL_VERSION,
      transport: {
        type: 'streamable-http',
        url: `${baseUrl}/api/mcp`,
      },
      authentication: {
        type: 'none',
      },
      capabilities: {
        tools: PUBLIC_MCP_TOOLS.map((t) => ({
          name: t.name,
          description: t.description,
        })),
        resources: ['reeltor://llms.txt', 'reeltor://llms-full.txt'],
      },
      links: {
        homepage: baseUrl,
        llmsTxt: `${baseUrl}/llms.txt`,
        llmsFullTxt: `${baseUrl}/llms-full.txt`,
        openApi: `${baseUrl}/api/public/openapi.json`,
        sitemap: `${baseUrl}/sitemap.xml`,
        rssFeed: `${baseUrl}/feed.xml`,
        jsonFeed: `${baseUrl}/feed.json`,
      },
    },
    {
      status: 200,
      headers: {
        'cache-control': 'public, max-age=300, s-maxage=300',
        ...PUBLIC_DISCOVERY_CORS_HEADERS,
      },
    },
  );
}
