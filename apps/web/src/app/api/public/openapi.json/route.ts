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

export async function GET() {
  if (!(await isPublicAiDiscoveryEnabled())) {
    return NextResponse.json({ error: 'public_ai_discovery_disabled' }, { status: 404 });
  }

  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = (instance.appUrl || env.APP_URL).replace(/\/$/, '');
  const brand = instance.companyName || instance.productName || 'Realtor';

  const spec = {
    openapi: '3.1.0',
    info: {
      title: `${brand} Public Real Estate Catalog API`,
      version: '1.0.0',
      description: `Read-only public API for discovering active real estate listings, agent profiles, feeds, and AI orientation files published on ${brand}.`,
      ...(instance.supportEmail
        ? { contact: { email: instance.supportEmail } }
        : {}),
    },
    servers: [{ url: baseUrl }],
    paths: {
      '/api/public/listings': {
        get: {
          operationId: 'searchPublicListings',
          summary: 'Search and filter active published listings',
          parameters: [
            { name: 'q', in: 'query', schema: { type: 'string' }, description: 'Free-text search' },
            { name: 'city', in: 'query', schema: { type: 'string' } },
            { name: 'neighborhood', in: 'query', schema: { type: 'string' } },
            { name: 'operation', in: 'query', schema: { type: 'string', enum: ['sale', 'rent', 'temporary'] } },
            { name: 'propertyType', in: 'query', schema: { type: 'string', enum: ['apartment', 'house', 'ph', 'office', 'commercial', 'warehouse', 'land'] } },
            { name: 'agent', in: 'query', schema: { type: 'string' }, description: 'Agent public slug' },
            { name: 'currency', in: 'query', schema: { type: 'string' } },
            { name: 'minPrice', in: 'query', schema: { type: 'number' } },
            { name: 'maxPrice', in: 'query', schema: { type: 'number' } },
            { name: 'minBeds', in: 'query', schema: { type: 'integer' } },
            { name: 'minBaths', in: 'query', schema: { type: 'integer' } },
            { name: 'minM2', in: 'query', schema: { type: 'number' } },
            { name: 'acceptsViewings', in: 'query', schema: { type: 'boolean' } },
            { name: 'locale', in: 'query', schema: { type: 'string', enum: ['en', 'es-AR', 'pt-BR'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
            { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } },
          ],
          responses: {
            '200': {
              description: 'Filtered active public listings',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/public/listings/{id}': {
        get: {
          operationId: 'getPublicListing',
          summary: 'Get a single active published listing by UUID, publicSlug, or slug',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'locale', in: 'query', schema: { type: 'string', enum: ['en', 'es-AR', 'pt-BR'] } },
          ],
          responses: {
            '200': {
              description: 'Listing details (JSON or Markdown via Accept: text/markdown)',
              content: {
                'application/json': { schema: { type: 'object' } },
                'text/markdown': { schema: { type: 'string' } },
              },
            },
            '404': { description: 'Listing not found' },
          },
        },
      },
      '/api/public/listings/{id}/markdown': {
        get: {
          operationId: 'getPublicListingMarkdown',
          summary: 'Get a clean LLM-friendly Markdown fact sheet for a listing',
          parameters: [
            { name: 'id', in: 'path', required: true, schema: { type: 'string' } },
          ],
          responses: {
            '200': {
              description: 'Listing fact sheet in Markdown',
              content: { 'text/markdown': { schema: { type: 'string' } } },
            },
            '404': { description: 'Listing not found' },
          },
        },
      },
      '/api/public/agents': {
        get: {
          operationId: 'listPublicAgents',
          summary: 'List published real estate agents and their active listing counts',
          parameters: [
            { name: 'locale', in: 'query', schema: { type: 'string', enum: ['en', 'es-AR', 'pt-BR'] } },
            { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
          ],
          responses: {
            '200': {
              description: 'Published agent profiles',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/api/mcp': {
        post: {
          operationId: 'invokePublicMcp',
          summary: 'Public read-only Streamable HTTP Model Context Protocol (JSON-RPC 2.0)',
          requestBody: {
            required: true,
            content: { 'application/json': { schema: { type: 'object' } } },
          },
          responses: {
            '200': {
              description: 'JSON-RPC 2.0 response',
              content: { 'application/json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/feed.json': {
        get: {
          operationId: 'getJsonFeed',
          summary: 'JSON Feed 1.1 of active published listings',
          responses: {
            '200': {
              description: 'JSON Feed 1.1 document',
              content: { 'application/feed+json': { schema: { type: 'object' } } },
            },
          },
        },
      },
      '/feed.xml': {
        get: {
          operationId: 'getRssFeed',
          summary: 'RSS 2.0 XML feed of active published listings',
          responses: {
            '200': {
              description: 'RSS 2.0 feed',
              content: { 'application/rss+xml': { schema: { type: 'string' } } },
            },
          },
        },
      },
    },
  };

  return NextResponse.json(spec, {
    status: 200,
    headers: {
      'cache-control': 'public, max-age=300, s-maxage=300',
      ...PUBLIC_DISCOVERY_CORS_HEADERS,
    },
  });
}
