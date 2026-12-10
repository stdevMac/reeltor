/**
 * POST /api/geo/geocode — forward-geocode an address to a map pin.
 *
 * Used by the listing form's location picker: the agent types an address and
 * clicks "locate", we resolve a lat/lng so the pin drops itself instead of
 * making them copy coordinates out of Google Maps.
 *
 * Body: { query: string, market?: 'AR' | 'BR' | 'UAE' | 'US' }
 *
 * Returns:
 *   200 { lat, lng, displayName }   — a pin was found
 *   200 { result: null }            — nothing found (NOT an error; the UI shows
 *                                     a gentle "couldn't find it, drag the pin")
 *   400 { error: 'invalid_body' }
 *   401 { error: 'unauthenticated' }
 *   429 { error: 'rate_limited' }
 *
 * Auth-gated and rate-limited (geocoding hits a shared free provider).
 */
import { NextResponse } from 'next/server';
import { z } from 'zod';
import { geocode, type GeoMarket } from '@reeltor/listings/geo';
import {
  abortWorkspaceMutationLease,
  acquireWorkspaceMutationLease,
  finalizeWorkspaceMutation,
  WorkspaceMutationInProgressError,
  WorkspaceMutationLeaseLostError,
  WorkspaceMutationViewerError,
} from '@reeltor/db';
import { ensureUser } from '@/lib/ensure-user';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';

export const runtime = 'nodejs';

const Body = z.object({
  query: z.string().min(1).max(500),
  market: z.enum(['AR', 'BR', 'UAE', 'US', 'MX', 'ES', 'UK']).nullish(),
});

// Geocoding is cheap but hits a shared free provider — keep it civil.
const RL_LIMIT = 30;
const RL_WINDOW_S = 60;

export async function POST(req: Request) {
  let user;
  try {
    user = await ensureUser();
  } catch {
    return NextResponse.json({ error: 'unauthenticated' }, { status: 401 });
  }
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }

  const rl = await checkRateLimit(`geocode:${user.id}`, RL_LIMIT, RL_WINDOW_S);
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let json: unknown;
  try {
    json = await req.json();
  } catch {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }
  const parsed = Body.safeParse(json);
  if (!parsed.success) {
    return NextResponse.json({ error: 'invalid_body' }, { status: 400 });
  }

  let lease: Awaited<ReturnType<typeof acquireWorkspaceMutationLease>>;
  try {
    lease = await acquireWorkspaceMutationLease(user.id, {
      operationKey: `geocode:${parsed.data.query}`,
      kind: 'geocode',
      reservedTtlMs: 30_000,
    });
  } catch (err) {
    if (err instanceof WorkspaceMutationViewerError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    if (err instanceof WorkspaceMutationInProgressError) {
      return NextResponse.json({ error: 'workspace_mutation_in_progress' }, { status: 409 });
    }
    throw err;
  }

  let result;
  try {
    result = await geocode(parsed.data.query, {
      market: (parsed.data.market as GeoMarket | null | undefined) ?? null,
    });
    await finalizeWorkspaceMutation(lease, async () => undefined);
  } catch (err) {
    await abortWorkspaceMutationLease(lease).catch(() => undefined);
    if (err instanceof WorkspaceMutationLeaseLostError) {
      return NextResponse.json({ error: 'authority_changed' }, { status: 409 });
    }
    throw err;
  }
  if (!result) {
    return NextResponse.json({ result: null }, { status: 200 });
  }
  return NextResponse.json(
    { lat: result.lat, lng: result.lng, displayName: result.displayName },
    { status: 200 },
  );
}
