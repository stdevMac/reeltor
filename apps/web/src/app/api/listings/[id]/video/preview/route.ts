import { NextResponse } from 'next/server';
import { and, eq, asc } from 'drizzle-orm';
import {
  actorRecordPredicate,
  abortWorkspaceMutationLease,
  acquireWorkspaceMutationLease,
  db,
  listings,
  listingPhotos,
  agentProfile,
  resolveBrandName,
  finalizeWorkspaceMutation,
  WorkspaceMutationInProgressError,
  WorkspaceMutationLeaseLostError,
  WorkspaceMutationViewerError,
} from '@reeltor/db';
import { withAuth } from '@/lib/api';
import { assertNotViewer, ViewerReadOnlyError } from '@/lib/org-context';
import { checkRateLimit } from '@/lib/rate-limit';
import { renderOverlayPng } from '@reeltor/media/overlay';
import { renderClosingCardPng } from '@reeltor/media/closing-card';
import { CLOSING_TEMPLATES, DEFAULT_CLOSING_TEMPLATE, isClosingTemplate } from '@reeltor/media/closing-templates';
import { buildScript } from '@reeltor/media/voiceover';
import { localeToLang, SUPPORTED_LANGUAGES, type Lang } from '@reeltor/media/voiceover-i18n';
import { publicDownload } from '@reeltor/storage-notify/r2';
import type { ListingMeta, AgentCard } from '@reeltor/media/types';
import { buildOverlayPrice } from '@/lib/overlay-price';

export const runtime = 'nodejs';

// Each preview rasterizes 1 overlay + N closing cards (Satori/PNG) — real CPU
// per request. Rate-limit it like the create route, and gate it on an active
// subscription (strictly pay-to-use; defense-in-depth behind the /app layout
// gate). 20 req/min per user is generous for a human tweaking a preview while
// still capping a scripted hammer. (L42)
const RL_LIMIT = 20;
const RL_WINDOW_S = 60;

export const POST = withAuth(async (
  user,
  req,
  ctx: { params: Promise<{ id: string }> },
) => {
  try {
    await assertNotViewer();
  } catch (err) {
    if (err instanceof ViewerReadOnlyError) {
      return NextResponse.json({ error: 'viewer_read_only' }, { status: 403 });
    }
    throw err;
  }
  const { id: listingId } = await ctx.params;

  const rl = await checkRateLimit(
    `listing-video-preview:${user.id}`,
    RL_LIMIT,
    RL_WINDOW_S,
  );
  if (!rl.allowed) {
    return NextResponse.json(
      { error: 'rate_limited', retryAfter: rl.retryAfter },
      { status: 429, headers: { 'Retry-After': String(rl.retryAfter) } },
    );
  }

  let reqBody: { language?: string } = {};
  try {
    reqBody = await req.json();
  } catch {
    /* empty body — defaults */
  }
  // Validate against SUPPORTED_LANGUAGES — an unknown value (e.g. "fr") would
  // index PHRASES[lang] as undefined and throw inside buildScript (500).
  const lang: Lang =
    reqBody.language && (SUPPORTED_LANGUAGES as string[]).includes(reqBody.language)
      ? (reqBody.language as Lang)
      : localeToLang(user.locale);

  let lease: Awaited<ReturnType<typeof acquireWorkspaceMutationLease>>;
  try {
    lease = await acquireWorkspaceMutationLease(user.id, {
      operationKey: `video-preview:${listingId}`,
      kind: 'video_preview',
      reservedTtlMs: 60_000,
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
  const scope = lease.scope;
  let finalized = false;

  // Once the reserved lease exists, every return and exception must either
  // finalize it or attempt an exact-token abort. Otherwise a render/storage
  // exception leaves the whole workspace blocked until lease expiry.
  try {

    const [listing] = await db
    .select({
      id: listings.id,
      isSample: listings.isSample,
      addressPublicPart: listings.addressPublicPart,
      addressFull: listings.addressFull,
      priceCents: listings.priceCents,
      currency: listings.currency,
      market: listings.market,
      beds: listings.beds,
      baths: listings.baths,
      m2: listings.m2,
    })
    .from(listings)
    .where(
      and(eq(listings.id, listingId), actorRecordPredicate(scope, listings)),
    );
  if (!listing) {
    return NextResponse.json({ error: 'not found' }, { status: 404 });
  }
  if (listing.isSample) {
    return NextResponse.json({ error: 'sample_read_only' }, { status: 403 });
  }

  const photos = await db
    .select({
      r2Key: listingPhotos.r2Key,
      touchedUpR2Key: listingPhotos.touchedUpR2Key,
    })
    .from(listingPhotos)
    .where(eq(listingPhotos.listingId, listingId))
    .orderBy(asc(listingPhotos.orderIndex));

  if (photos.length === 0) {
    return NextResponse.json({ error: 'no photos' }, { status: 422 });
  }

  // Build listing meta. Group the overlay price by the listing's MARKET locale
  // (es-AR → 280.000), not hardcoded en-US commas — matches the create route
  // and every other money surface (L16).
  const meta: ListingMeta = {
    address: listing.addressPublicPart ?? listing.addressFull ?? '',
    price: buildOverlayPrice(listing.priceCents, listing.currency, listing.market),
    beds: listing.beds ?? undefined,
    baths: listing.baths ?? undefined,
    sqm: listing.m2 ?? undefined,
  };

  // Load agent profile
  const [profile] = await db
    .select({
      displayName: agentProfile.displayName,
      personalWhatsappE164: agentProfile.personalWhatsappE164,
      palette: agentProfile.palette,
      closingCardTemplate: agentProfile.closingCardTemplate,
    })
    .from(agentProfile)
    .where(eq(agentProfile.userId, user.id));

  // Team members inherit the COMPANY brand; solo users / un-branded orgs
  // resolve to their personal brandName (today's value).
  const brandName = (await resolveBrandName(user.id)) ?? undefined;

  // Render overlay preview (base64 PNG)
  const overlayBuf = await renderOverlayPng(meta, { brandName });

  // Render closing card preview
  const card: AgentCard = {
    displayName: profile?.displayName ?? user.email?.split('@')[0] ?? 'Agent',
    email: user.email ?? '',
    phone: profile?.personalWhatsappE164 ?? undefined,
    brandName,
    primaryColor: (profile?.palette as any)?.primary ?? undefined,
  };
  const closingCardVariants = await Promise.all(
    CLOSING_TEMPLATES.map(async (template) => ({
      template,
      url: `data:image/png;base64,${(
        await renderClosingCardPng(card, { template, aspect: '16:9' })
      ).toString('base64')}`,
    })),
  );

  // Generate voiceover script text
  const voiceoverScript = buildScript(meta, lang);

  // Photo thumbnail URLs (first 5)
  const heroPhotos = photos.slice(0, 5);
  const photoUrls = await Promise.all(
    heroPhotos.map(async (p) => {
      const key = p.touchedUpR2Key ?? p.r2Key;
      try {
        return await publicDownload(key, 300);
      } catch {
        return null;
      }
    }),
  );

  try {
    await finalizeWorkspaceMutation(lease, async () => undefined);
    finalized = true;
  } catch (err) {
    if (err instanceof WorkspaceMutationLeaseLostError) {
      return NextResponse.json({ error: 'authority_changed' }, { status: 409 });
    }
    throw err;
  }

  return NextResponse.json({
    overlayUrl: `data:image/png;base64,${overlayBuf.toString('base64')}`,
    closingCardVariants,
    profileDefaultTemplate: isClosingTemplate(profile?.closingCardTemplate)
      ? profile.closingCardTemplate
      : DEFAULT_CLOSING_TEMPLATE,
    voiceoverScript,
    thumbnails: photoUrls.filter(Boolean),
    profileComplete: !!(profile?.displayName && profile?.personalWhatsappE164),
  });
  } finally {
    if (!finalized) {
      await abortWorkspaceMutationLease(lease).catch(() => undefined);
    }
  }
});
