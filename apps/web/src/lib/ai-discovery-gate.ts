import { getSetting } from '@reeltor/db';

/**
 * Controls whether the public read-only AI discovery endpoints (/api/mcp,
 * /api/public/listings, /api/public/agents, /api/public/openapi.json,
 * /.well-known/mcp.json, /.well-known/agent-card.json) are active.
 * Defaults to enabled so self-hosted brokerages are discoverable out of the box.
 */
export async function isPublicAiDiscoveryEnabled(): Promise<boolean> {
  const raw = await getSetting('PUBLIC_AI_DISCOVERY_ENABLED').catch(() => undefined);
  return (raw ?? 'true').trim().toLowerCase() !== 'false';
}

export const PUBLIC_DISCOVERY_CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-session-id',
} as const;
