/**
 * GET /feed/{agent-slug}/{portal}.{xml|json}
 *
 * PUBLIC and UNAUTHENTICATED by design: portals pull this on a schedule and
 * cannot hold a credential. Three rules make that safe.
 *   1. It serves nothing until the agent flips portal_feed_enabled on.
 *   2. Its contents come from loadFeedBundle, which reuses the SAME projection
 *      as the public profile page. It can never be more permissive than /u.
 *   3. It resolves the portal through PortalFeedRegistry, whose `resolve`
 *      rejects anything that is not a bare [a-z0-9-] id, so the {file} segment
 *      can never become a path traversal.
 *
 * NOTE ON ROUTING: this route lives OUTSIDE [locale] on purpose, and the
 * {file} segment MUST carry an extension. The middleware matcher
 * (apps/web/src/middleware.ts:330) excludes any path containing a dot, so a
 * dotted path skips next-intl entirely. An extensionless /feed/a/bayut would
 * be rewritten by next-intl and 404 as an unknown locale.
 */
import { NextResponse } from 'next/server';
import { PortalFeedRegistry } from '@reeltor/listings/feeds';
import type { FeedRecord, FeedRejection } from '@reeltor/listings/feeds';
import { recordPortalFeedPull } from '@reeltor/db';
import { env } from '@/env';
import { loadFeedBundle } from '@/lib/feed-listing';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Split "bayut.xml" into its portal id and extension. */
export function parseFeedFile(
  file: string,
): { portalId: string; ext: string } | null {
  const decoded = (() => {
    try {
      return decodeURIComponent(file);
    } catch {
      return file;
    }
  })();
  const dot = decoded.lastIndexOf('.');
  if (dot <= 0 || dot === decoded.length - 1) return null;
  return {
    portalId: decoded.slice(0, dot),
    ext: decoded.slice(dot + 1).toLowerCase(),
  };
}

const NOT_FOUND = () =>
  new NextResponse('not found', {
    status: 404,
    headers: { 'cache-control': 'public, max-age=60' },
  });

export async function GET(
  req: Request,
  ctx: { params: Promise<{ slug: string; file: string }> },
) {
  const { slug, file } = await ctx.params;
  const parsed = parseFeedFile(file);
  if (!parsed) return NOT_FOUND();

  const mapper = PortalFeedRegistry.resolve(parsed.portalId);
  if (!mapper) return NOT_FOUND();
  // The extension is part of the contract: a portal expecting XML must never
  // be handed JSON because someone guessed the other suffix.
  if (parsed.ext !== mapper.format) return NOT_FOUND();

  const bundle = await loadFeedBundle(slug);
  if (!bundle) return NOT_FOUND();

  // A renamed agent keeps working: 308 to the canonical feed URL so the portal
  // updates its stored address instead of silently going empty.
  if (bundle.movedFrom) {
    return NextResponse.redirect(
      new URL(`/feed/${bundle.canonicalSlug}/${mapper.id}.${mapper.format}`, env.APP_URL),
      308,
    );
  }
  if (!bundle.enabled) return NOT_FOUND();

  const records: FeedRecord[] = [];
  let rejected = 0;
  for (const listing of bundle.listings) {
    const result = mapper.map(listing, bundle.agent);
    if (result.ok) records.push(result.record);
    else {
      rejected += 1;
      void (result.rejections satisfies FeedRejection[]);
    }
  }

  const body = mapper.render(records, bundle.agent);

  try {
    await recordPortalFeedPull({
      userId: bundle.userId,
      portalId: mapper.id,
      listingCount: records.length,
      rejectedCount: rejected,
      statusCode: 200,
      userAgent: req.headers.get('user-agent'),
    });
  } catch (err) {
    // Telemetry must never break the feed a portal depends on.
    console.error('[feed] failed to record pull', err);
  }

  return new NextResponse(body, {
    status: 200,
    headers: {
      'content-type': mapper.contentType,
      // Five minutes is short enough that a price edit reaches the portal on
      // its next pull, long enough that a chatty crawler cannot hammer the DB.
      'cache-control': 'public, max-age=300, s-maxage=300',
      // The feed is machine food. Keeping it out of the index also keeps it
      // from competing with the agent's own public listing pages.
      'x-robots-tag': 'noindex, nofollow',
    },
  });
}
