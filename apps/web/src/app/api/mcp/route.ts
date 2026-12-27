import { NextResponse } from 'next/server';
import { env } from '@/env';
import { getInstanceConfig } from '@/lib/instance-config';
import { checkRateLimit, clientIpFromHeaders } from '@/lib/rate-limit';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '@/components/instance-provider';
import {
  isPublicAiDiscoveryEnabled,
  PUBLIC_DISCOVERY_CORS_HEADERS,
} from '@/lib/ai-discovery-gate';
import {
  handlePublicMcpRequest,
  MCP_PROTOCOL_VERSION,
  PUBLIC_MCP_TOOLS,
  type JsonRpcRequest,
} from '@/lib/public-mcp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function OPTIONS() {
  return new NextResponse(null, {
    status: 204,
    headers: PUBLIC_DISCOVERY_CORS_HEADERS,
  });
}

/**
 * Friendly discovery metadata for clients that GET /api/mcp.
 * Streamable HTTP MCP JSON-RPC requests use POST /api/mcp.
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
      name: brand,
      protocol: 'mcp',
      protocolVersion: MCP_PROTOCOL_VERSION,
      transport: 'streamable-http',
      endpoint: `${baseUrl}/api/mcp`,
      authentication: 'none',
      readOnly: true,
      tools: PUBLIC_MCP_TOOLS.map((t) => ({ name: t.name, description: t.description })),
      discovery: {
        mcpCard: `${baseUrl}/.well-known/mcp.json`,
        agentCard: `${baseUrl}/.well-known/agent-card.json`,
        openApi: `${baseUrl}/api/public/openapi.json`,
        llmsTxt: `${baseUrl}/llms.txt`,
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

/**
 * Stateless public read-only Streamable HTTP MCP endpoint.
 * Strictly serves published, non-sample, non-demo listings and public agent
 * profiles — never mutates state or accesses private workspace records.
 */
export async function POST(req: Request) {
  if (!(await isPublicAiDiscoveryEnabled())) {
    return NextResponse.json(
      {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32000, message: 'Public AI discovery is disabled on this instance.' },
      },
      { status: 404, headers: PUBLIC_DISCOVERY_CORS_HEADERS },
    );
  }

  // Anonymous and database-backed (slot search included), with up to ten calls
  // in one batch.
  const rl = await checkRateLimit(
    `public-mcp:${clientIpFromHeaders(req.headers)}`,
    120,
    60,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32000, message: 'Rate limit exceeded.' } },
      {
        status: 429,
        headers: { 'Retry-After': String(rl.retryAfter), ...PUBLIC_DISCOVERY_CORS_HEADERS },
      },
    );
  }

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } },
      { status: 400, headers: PUBLIC_DISCOVERY_CORS_HEADERS },
    );
  }

  const instance = await getInstanceConfig().catch(() => DEFAULT_PUBLIC_INSTANCE_CONFIG);
  const baseUrl = (instance.appUrl || env.APP_URL).replace(/\/$/, '');
  const brand = instance.companyName || instance.productName || 'Realtor';
  const ctx = { baseUrl, brand };

  if (Array.isArray(body)) {
    const responses = (
      await Promise.all(
        body.slice(0, 10).map((item) => {
          if (
            !item ||
            typeof item !== 'object' ||
            (item as Record<string, unknown>).jsonrpc !== '2.0' ||
            typeof (item as Record<string, unknown>).method !== 'string'
          ) {
            return Promise.resolve({
              jsonrpc: '2.0' as const,
              id: null,
              error: { code: -32600, message: 'Invalid Request' },
            });
          }
          return handlePublicMcpRequest(item as JsonRpcRequest, ctx);
        }),
      )
    ).filter((r): r is NonNullable<typeof r> => r !== null);
    if (responses.length === 0) {
      return new NextResponse(null, { status: 202, headers: PUBLIC_DISCOVERY_CORS_HEADERS });
    }
    return NextResponse.json(responses, {
      status: 200,
      headers: {
        'cache-control': 'no-store',
        ...PUBLIC_DISCOVERY_CORS_HEADERS,
      },
    });
  }

  if (
    !body ||
    typeof body !== 'object' ||
    (body as Record<string, unknown>).jsonrpc !== '2.0' ||
    typeof (body as Record<string, unknown>).method !== 'string'
  ) {
    return NextResponse.json(
      { jsonrpc: '2.0', id: null, error: { code: -32600, message: 'Invalid Request' } },
      { status: 400, headers: PUBLIC_DISCOVERY_CORS_HEADERS },
    );
  }

  const response = await handlePublicMcpRequest(body as JsonRpcRequest, ctx);
  if (response === null) {
    return new NextResponse(null, { status: 202, headers: PUBLIC_DISCOVERY_CORS_HEADERS });
  }
  return NextResponse.json(response, {
    status: 200,
    headers: {
      'cache-control': 'no-store',
      ...PUBLIC_DISCOVERY_CORS_HEADERS,
    },
  });
}
