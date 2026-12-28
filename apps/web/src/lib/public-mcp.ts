import { and, eq } from 'drizzle-orm';
import { agentProfile, db, listings } from '@reeltor/db';
import { computeOpenSlots } from '@reeltor/scheduling';
import { isPublicListingVisible } from '@reeltor/listings';
import { defaultLocale } from '@reeltor/i18n';
import {
  loadPublicAgents,
  loadPublicListingBySlug,
  loadPublicListings,
  type PublicCatalogSearchFilters,
} from '@/lib/public-catalog';
import { buildLlmsFullTxt, buildLlmsTxt } from '@/lib/llms-txt';

export const MCP_PROTOCOL_VERSION = '2025-03-26';

export const PUBLIC_MCP_TOOLS = [
  {
    name: 'search_listings',
    description:
      'Search active publicly published real estate listings by keyword, city, neighborhood, operation (sale/rent), property type, price range, bedrooms, bathrooms, or area.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Free-text search across title, neighborhood, amenities, and description' },
        city: { type: 'string', description: 'City name filter' },
        neighborhood: { type: 'string', description: 'Neighborhood name filter' },
        operationType: { type: 'string', enum: ['sale', 'rent', 'temporary'], description: 'Transaction type' },
        propertyType: {
          type: 'string',
          enum: ['apartment', 'house', 'ph', 'office', 'commercial', 'warehouse', 'land'],
        },
        agentSlug: { type: 'string', description: 'Filter by agent public slug' },
        currency: { type: 'string', description: '3-letter ISO currency code (e.g. USD, ARS, BRL, AED)' },
        minPrice: { type: 'number', description: 'Minimum price in major currency units' },
        maxPrice: { type: 'number', description: 'Maximum price in major currency units' },
        minBeds: { type: 'integer', minimum: 0 },
        minBaths: { type: 'number', minimum: 0 },
        minM2: { type: 'number', minimum: 0, description: 'Minimum total area in square meters' },
        acceptsViewings: { type: 'boolean', description: 'Only return listings with online viewing booking enabled' },
        limit: { type: 'integer', minimum: 1, maximum: 50, default: 20 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_listing',
    description:
      'Retrieve complete public details for a specific listing by its publicSlug, slug, or id, including photos, amenities, recurring fees, coordinates, agent info, and booking URL.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Listing publicSlug, slug, or UUID id' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
  {
    name: 'list_agents',
    description:
      'List published real estate agents and advisors with their specialties, cities, areas served, spoken languages, and active listing counts.',
    inputSchema: {
      type: 'object',
      properties: {
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'get_viewing_slots',
    description:
      'Check live available viewing time slots for a published listing that accepts online viewing bookings, returning ISO-8601 timestamps and the direct booking URL.',
    inputSchema: {
      type: 'object',
      properties: {
        slug: { type: 'string', description: 'Listing publicSlug or UUID id' },
      },
      required: ['slug'],
      additionalProperties: false,
    },
  },
] as const;

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

function asString(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}

function asNumber(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function asBoolean(v: unknown): boolean | undefined {
  return typeof v === 'boolean' ? v : undefined;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function handlePublicMcpRequest(
  req: JsonRpcRequest,
  ctx: { baseUrl: string; brand: string; locale?: string },
): Promise<JsonRpcResponse | null> {
  const id = req.id ?? null;
  const origin = ctx.baseUrl.replace(/\/$/, '');
  const locale = ctx.locale ?? defaultLocale;

  // JSON-RPC: a notification never gets a response, whatever its name.
  if (req.method.startsWith('notifications/')) {
    return null;
  }

  if (req.method === 'ping') {
    return { jsonrpc: '2.0', id, result: {} };
  }

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false },
          resources: { subscribe: false, listChanged: false },
        },
        serverInfo: {
          name: ctx.brand,
          version: '1.0.0',
        },
        instructions: `Public read-only real estate catalog for ${ctx.brand}. Use search_listings, get_listing, list_agents, and get_viewing_slots to answer buyer questions with direct citations to canonical listing and booking URLs.`,
      },
    };
  }

  if (req.method === 'tools/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: { tools: PUBLIC_MCP_TOOLS },
    };
  }

  if (req.method === 'resources/list') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        resources: [
          {
            uri: 'reeltor://llms.txt',
            name: `${ctx.brand} AI Orientation Index`,
            description: 'Concise Markdown index of agents, active listings, feeds, and endpoints.',
            mimeType: 'text/markdown',
          },
          {
            uri: 'reeltor://llms-full.txt',
            name: `${ctx.brand} Full Listing Corpus`,
            description: 'Complete Markdown catalog of active published properties and platform capabilities.',
            mimeType: 'text/markdown',
          },
        ],
      },
    };
  }

  if (req.method === 'resources/read') {
    const uri = asString(req.params?.uri);
    if (uri !== 'reeltor://llms.txt' && uri !== 'reeltor://llms-full.txt') {
      return {
        jsonrpc: '2.0',
        id,
        error: { code: -32602, message: `Unknown resource URI: ${uri ?? ''}` },
      };
    }
    const [agents, listingsResult] = await Promise.all([
      loadPublicAgents({ baseUrl: origin, locale, limit: 50 }).catch(() => []),
      loadPublicListings({ baseUrl: origin, locale: ctx.locale, filters: { limit: 100 } }).catch(() => ({
        items: [],
        total: 0,
      })),
    ]);
    const text =
      uri === 'reeltor://llms.txt'
        ? buildLlmsTxt({
            baseUrl: origin,
            brand: ctx.brand,
            agents,
            listings: listingsResult.items,
            publicAiDiscovery: true,
          })
        : buildLlmsFullTxt({
            baseUrl: origin,
            brand: ctx.brand,
            agents,
            listings: listingsResult.items,
            publicAiDiscovery: true,
          });
    return {
      jsonrpc: '2.0',
      id,
      result: {
        contents: [{ uri, mimeType: 'text/markdown', text }],
      },
    };
  }

  if (req.method === 'tools/call') {
    const toolName = asString(req.params?.name);
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;

    if (toolName === 'search_listings') {
      const filters: PublicCatalogSearchFilters = {
        query: asString(args.query),
        city: asString(args.city),
        neighborhood: asString(args.neighborhood),
        operationType: asString(args.operationType),
        propertyType: asString(args.propertyType),
        agentSlug: asString(args.agentSlug),
        currency: asString(args.currency),
        minPrice: asNumber(args.minPrice),
        maxPrice: asNumber(args.maxPrice),
        minBeds: asNumber(args.minBeds),
        minBaths: asNumber(args.minBaths),
        minM2: asNumber(args.minM2),
        acceptsViewings: asBoolean(args.acceptsViewings),
        limit: Math.min(Math.max(1, asNumber(args.limit) ?? 20), 50),
      };
      const result = await loadPublicListings({
        baseUrl: origin,
        locale: ctx.locale,
        filters,
      });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                { total: result.total, count: result.items.length, listings: result.items },
                null,
                2,
              ),
            },
          ],
          structuredContent: {
            total: result.total,
            count: result.items.length,
            listings: result.items,
          },
        },
      };
    }

    if (toolName === 'get_listing') {
      const slug = asString(args.slug);
      if (!slug) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing required argument: slug' },
        };
      }
      const listing = await loadPublicListingBySlug({ slug, baseUrl: origin, locale: ctx.locale });
      if (!listing) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Listing not found: ${slug}` }],
          },
        };
      }
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(listing, null, 2) }],
          structuredContent: listing,
        },
      };
    }

    if (toolName === 'list_agents') {
      const limit = Math.min(Math.max(1, asNumber(args.limit) ?? 50), 100);
      const agents = await loadPublicAgents({ baseUrl: origin, locale, limit });
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({ count: agents.length, agents }, null, 2),
            },
          ],
          structuredContent: { count: agents.length, agents },
        },
      };
    }

    if (toolName === 'get_viewing_slots') {
      const slug = asString(args.slug);
      if (!slug) {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32602, message: 'Missing required argument: slug' },
        };
      }
      const whereClause = UUID_RE.test(slug)
        ? eq(listings.id, slug)
        : eq(listings.publicSlug, slug);
      const [row] = await db
        .select({
          id: listings.id,
          userId: listings.userId,
          orgId: listings.orgId,
          publicSlug: listings.publicSlug,
          status: listings.status,
          isPublished: listings.isPublished,
          isSample: listings.isSample,
          isDemo: listings.isDemo,
          acceptsViewings: listings.acceptsViewings,
          timezone: agentProfile.timezone,
        })
        .from(listings)
        .innerJoin(agentProfile, eq(agentProfile.userId, listings.userId))
        .where(and(whereClause, eq(listings.isPublished, true)))
        .limit(1);

      if (!row || !isPublicListingVisible(row) || row.status !== 'active') {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            isError: true,
            content: [{ type: 'text', text: `Active public listing not found: ${slug}` }],
          },
        };
      }
      if (!row.acceptsViewings) {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    acceptsViewings: false,
                    slots: [],
                    message: 'Online viewing scheduling is not enabled for this listing.',
                  },
                  null,
                  2,
                ),
              },
            ],
          },
        };
      }
      const slots = await computeOpenSlots(row.userId, {
        workspaceOrgId: row.orgId,
      });
      const payload = {
        acceptsViewings: true,
        timezone: row.timezone ?? 'UTC',
        bookingUrl: row.publicSlug
          ? `${origin}/${locale}/p/${row.publicSlug}/book`
          : null,
        slots: slots.slice(0, 30).map((s) => ({
          startAt: s.startUtc.toISOString(),
          endAt: s.endUtc.toISOString(),
        })),
      };
      return {
        jsonrpc: '2.0',
        id,
        result: {
          content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        },
      };
    }

    return {
      jsonrpc: '2.0',
      id,
      error: { code: -32601, message: `Unknown tool: ${toolName ?? ''}` },
    };
  }

  return {
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Method not found: ${req.method}` },
  };
}
