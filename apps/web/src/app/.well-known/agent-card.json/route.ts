import { NextResponse } from 'next/server';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import {
  isPublicAiDiscoveryEnabled,
  PUBLIC_DISCOVERY_CORS_HEADERS,
} from '@/lib/ai-discovery-gate';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: PUBLIC_DISCOVERY_CORS_HEADERS,
  });
}

/**
 * A2A (Agent2Agent) discovery card describing this brokerage's public
 * real-estate capabilities, interfaces, and read-only MCP/OpenAPI endpoints.
 */
export async function GET() {
  if (!(await isPublicAiDiscoveryEnabled())) {
    return NextResponse.json({ error: 'public_ai_discovery_disabled' }, { status: 404 });
  }

  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = (instance.appUrl || env.APP_URL).replace(/\/$/, '');
  const brand = instance.companyName || instance.productName || 'Realtor';

  return NextResponse.json(
    {
      name: `${brand} Real Estate Concierge`,
      description: `Discover active real estate listings, check agent profiles, inspect property details, and check live viewing availability on ${brand}.`,
      url: baseUrl,
      version: '1.0.0',
      documentationUrl: `${baseUrl}/llms.txt`,
      provider: {
        organization: brand,
        url: baseUrl,
      },
      capabilities: {
        streaming: false,
        pushNotifications: false,
        stateTransitionHistory: false,
      },
      defaultInputModes: ['text/plain', 'application/json'],
      defaultOutputModes: ['application/json', 'text/markdown'],
      interfaces: {
        mcp: `${baseUrl}/api/mcp`,
        mcpDiscovery: `${baseUrl}/.well-known/mcp.json`,
        openApi: `${baseUrl}/api/public/openapi.json`,
        llmsTxt: `${baseUrl}/llms.txt`,
        rssFeed: `${baseUrl}/feed.xml`,
        jsonFeed: `${baseUrl}/feed.json`,
      },
      skills: [
        {
          id: 'search-listings',
          name: 'Search Active Listings',
          description: 'Filter active properties for sale or rent by neighborhood, city, price, bedrooms, bathrooms, and area.',
          tags: ['real-estate', 'listings', 'search'],
        },
        {
          id: 'property-details',
          name: 'Inspect Property Details',
          description: 'Retrieve full public property specifications, photos, fees, coordinates, and canonical links.',
          tags: ['real-estate', 'property', 'markdown'],
        },
        {
          id: 'viewing-availability',
          name: 'Check Viewing Availability',
          description: 'Inspect live open viewing time slots for a property and obtain its direct booking URL.',
          tags: ['real-estate', 'scheduling', 'viewings'],
        },
      ],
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
