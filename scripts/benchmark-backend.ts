/**
 * Backend performance benchmark — opt-in via DATABASE_URL.
 *
 * Usage:
 *   DATABASE_URL=postgres://reeltor:reeltor@localhost:5433/reeltor \
 *     pnpm exec tsx scripts/benchmark-backend.ts [--label before|after]
 *
 * Seeds synthetic data at configurable scale, times critical hot-path queries,
 * and prints a JSON summary for before/after comparison.
 */
import { performance } from 'node:perf_hooks';
import { sql, eq, and, inArray, desc, asc, gte } from 'drizzle-orm';
import {
  conversations,
  creditLedger,
  db,
  getBalances,
  listingPhotos,
  listings,
  marketingEvents,
  messages,
  users,
  videos,
} from '@reeltor/db';
import {
  getConversationModeCounts,
  listConversationsForAgent,
} from '../apps/web/src/lib/threads';
import { getCoverPhotos, getListingPhotoSummaries } from '@reeltor/listings';

const LABEL = process.argv.includes('--label')
  ? process.argv[process.argv.indexOf('--label') + 1] ?? 'run'
  : 'run';

const CONVERSATIONS = 100;
const MESSAGES_PER_CONV = 50;
const LISTINGS = 20;
const PHOTOS_PER_LISTING = 12;
const LEDGER_ROWS = 5000;

async function time<T>(name: string, fn: () => Promise<T>): Promise<{ name: string; ms: number }> {
  const start = performance.now();
  await fn();
  return { name, ms: Math.round((performance.now() - start) * 100) / 100 };
}

async function seed(): Promise<{ userId: string; listingIds: string[]; convIds: string[] }> {
  const [u] = await db
    .insert(users)
    .values({ email: `bench-${Date.now()}@test.local` })
    .returning();
  if (!u) throw new Error('user seed failed');
  const userId = u.id;

  const listingIds: string[] = [];
  for (let i = 0; i < LISTINGS; i++) {
    const [l] = await db
      .insert(listings)
      .values({
        userId,
        slug: `bench-l-${i}-${userId.slice(0, 6)}`,
        publicSlug: `bench-pub-${i}-${userId.slice(0, 6)}`,
        status: 'active',
        addressFull: `${i} Benchmark St`,
        neighborhood: 'Palermo',
        propertyType: 'apartment',
        priceCents: 100_000_00 + i * 1000,
        currency: 'USD',
      })
      .returning();
    if (!l) throw new Error('listing seed failed');
    listingIds.push(l.id);

    const photoRows = Array.from({ length: PHOTOS_PER_LISTING }, (_, j) => ({
      listingId: l.id,
      r2Key: `bench/${l.id}/${j}.jpg`,
      orderIndex: j,
      isPublic: true,
    }));
    await db.insert(listingPhotos).values(photoRows);

    await db.insert(videos).values({
      userId,
      listingId: l.id,
      status: 'ready',
      inputType: 'upload',
    });
    // Extra older videos to stress the listings-page dedup query
    for (let v = 0; v < 4; v++) {
      await db.insert(videos).values({
        userId,
        listingId: l.id,
        status: 'failed',
        inputType: 'upload',
      });
    }
  }

  const convIds: string[] = [];
  for (let i = 0; i < CONVERSATIONS; i++) {
    const [c] = await db
      .insert(conversations)
      .values({
        userId,
        listingId: listingIds[i % listingIds.length] ?? null,
        buyerJid: `5491${String(i).padStart(6, '0')}@s.whatsapp.net`,
        buyerName: `Buyer ${i}`,
        mode: i % 5 === 0 ? 'paused' : 'auto',
        pendingContact: false,
        lastMessageAt: new Date(Date.now() - i * 60_000),
      })
      .returning();
    if (!c) throw new Error('conv seed failed');
    convIds.push(c.id);

    const msgRows = Array.from({ length: MESSAGES_PER_CONV }, (_, j) => ({
      conversationId: c.id,
      direction: j % 2 === 0 ? 'in' : 'out',
      bodyText: `Message ${j} in conversation ${i}`,
      createdAt: new Date(Date.now() - (MESSAGES_PER_CONV - j) * 1000),
    }));
    await db.insert(messages).values(msgRows);
  }

  const ledgerRows = Array.from({ length: LEDGER_ROWS }, (_, i) => ({
    userId,
    kind: (['message', 'video', 'touchup', 'post'] as const)[i % 4],
    delta: i % 7 === 0 ? -1 : 1,
    reason: 'monthly_grant' as const,
  }));
  // Batch insert for speed
  const BATCH = 500;
  for (let i = 0; i < ledgerRows.length; i += BATCH) {
    await db.insert(creditLedger).values(ledgerRows.slice(i, i + BATCH));
  }

  await db.insert(marketingEvents).values(
    listingIds.slice(0, 5).map((listingId, i) => ({
      userId,
      listingId,
      event: 'listing_price_changed',
      opportunityType: 'price_drop',
      metadata: { previousPriceCents: 200_000_00, priceCents: 180_000_00 },
      createdAt: new Date(Date.now() - i * 86_400_000),
    })),
  );

  return { userId, listingIds, convIds };
}

async function benchMarketingLoader(userId: string, listingIds: string[]) {
  // OLD pattern: photos + videos sequential, then events.
  const photos = listingIds.length
    ? await db
        .select()
        .from(listingPhotos)
        .where(inArray(listingPhotos.listingId, listingIds))
        .orderBy(listingPhotos.listingId, asc(listingPhotos.orderIndex))
    : [];
  const readyVideos = listingIds.length
    ? await db
        .select({ listingId: videos.listingId })
        .from(videos)
        .where(
          and(
            inArray(videos.listingId, listingIds),
            eq(videos.status, 'ready'),
          ),
        )
    : [];
  const recentEvents = await db
    .select({
      listingId: marketingEvents.listingId,
      eventType: marketingEvents.event,
      metadata: marketingEvents.metadata,
      createdAt: marketingEvents.createdAt,
    })
    .from(marketingEvents)
    .where(
      and(
        eq(marketingEvents.userId, userId),
        gte(
          marketingEvents.createdAt,
          new Date(Date.now() - 30 * 86_400_000),
        ),
      ),
    )
    .orderBy(desc(marketingEvents.createdAt));
  return { photos: photos.length, readyVideos: readyVideos.length, recentEvents: recentEvents.length };
}

async function benchMarketingLoaderParallel(userId: string, listingIds: string[]) {
  const [photos, readyVideos, recentEvents] = listingIds.length
    ? await Promise.all([
        db
          .select()
          .from(listingPhotos)
          .where(inArray(listingPhotos.listingId, listingIds))
          .orderBy(listingPhotos.listingId, asc(listingPhotos.orderIndex)),
        db
          .select({ listingId: videos.listingId })
          .from(videos)
          .where(
            and(
              inArray(videos.listingId, listingIds),
              eq(videos.status, 'ready'),
            ),
          ),
        db
          .select({
            listingId: marketingEvents.listingId,
            eventType: marketingEvents.event,
            metadata: marketingEvents.metadata,
            createdAt: marketingEvents.createdAt,
          })
          .from(marketingEvents)
          .where(
            and(
              eq(marketingEvents.userId, userId),
              gte(
                marketingEvents.createdAt,
                new Date(Date.now() - 30 * 86_400_000),
              ),
            ),
          )
          .orderBy(desc(marketingEvents.createdAt)),
      ])
    : [[], [], []];
  return { photos: photos.length, readyVideos: readyVideos.length, recentEvents: recentEvents.length };
}

async function benchVideosDistinctOn(userId: string, listingIds: string[]) {
  const latestVideos = await db
    .selectDistinctOn([videos.listingId], {
      id: videos.id,
      listingId: videos.listingId,
      status: videos.status,
    })
    .from(videos)
    .where(and(eq(videos.userId, userId), inArray(videos.listingId, listingIds)))
    .orderBy(videos.listingId, desc(videos.createdAt));
  return latestVideos.length;
}

async function benchLoadHistoryOptimized(convId: string) {
  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, convId))
    .orderBy(desc(messages.createdAt))
    .limit(40);
  return rows.slice().reverse();
}

async function benchProfileNPlus1(listingIds: string[]) {
  // Simulates the OLD public-page-loaders pattern: 2 queries per listing
  await Promise.all(
    listingIds.map(async (listingId) => {
      await db
        .select({ r2Key: listingPhotos.r2Key })
        .from(listingPhotos)
        .where(and(eq(listingPhotos.listingId, listingId), eq(listingPhotos.isPublic, true)))
        .orderBy(asc(listingPhotos.orderIndex))
        .limit(1);
      await db
        .select({ count: sql<number>`cast(count(*) as int)` })
        .from(listingPhotos)
        .where(and(eq(listingPhotos.listingId, listingId), eq(listingPhotos.isPublic, true)));
    }),
  );
}

async function benchVideosDedup(userId: string, listingIds: string[]) {
  const latestVideos = await db
    .select({
      id: videos.id,
      listingId: videos.listingId,
      status: videos.status,
    })
    .from(videos)
    .where(and(eq(videos.userId, userId), inArray(videos.listingId, listingIds)))
    .orderBy(desc(videos.createdAt));
  const videoMap = new Map<string, { id: string; status: string }>();
  for (const v of latestVideos) {
    if (v.listingId && !videoMap.has(v.listingId)) {
      videoMap.set(v.listingId, { id: v.id, status: v.status });
    }
  }
  return videoMap.size;
}

async function benchLoadHistory(convId: string) {
  const rows = await db
    .select()
    .from(messages)
    .where(eq(messages.conversationId, convId))
    .orderBy(sql`${messages.createdAt} asc`);
  return rows.slice(-40);
}

async function main() {
  if (!process.env.DATABASE_URL) {
    console.error('DATABASE_URL required');
    process.exit(1);
  }

  console.error(`[benchmark] seeding (${LABEL})...`);
  const { userId, listingIds, convIds } = await seed();
  const sampleConv = convIds[0]!;

  const useOptimized = LABEL === 'after';

  const results = await Promise.all([
    time('inbox.listConversations', () => listConversationsForAgent(userId)),
    time('inbox.modeCounts', () => getConversationModeCounts(userId)),
    time('credits.getBalances', () => getBalances(userId)),
    time(
      'marketing.loadPageData',
      () =>
        useOptimized
          ? benchMarketingLoaderParallel(userId, listingIds)
          : benchMarketingLoader(userId, listingIds),
    ),
    time('listings.getCoverPhotos', () => getCoverPhotos(listingIds)),
    time(
      'profile.photos',
      () =>
        useOptimized
          ? getListingPhotoSummaries(listingIds, { publicOnly: true })
          : benchProfileNPlus1(listingIds),
    ),
    time(
      'listings.videosDedup',
      () =>
        useOptimized
          ? benchVideosDistinctOn(userId, listingIds)
          : benchVideosDedup(userId, listingIds),
    ),
    time(
      'listingChat.loadHistory',
      () =>
        useOptimized
          ? benchLoadHistoryOptimized(sampleConv)
          : benchLoadHistory(sampleConv),
    ),
  ]);

  const summary = {
    label: LABEL,
    scale: { conversations: CONVERSATIONS, listings: LISTINGS, ledgerRows: LEDGER_ROWS },
    results,
    totalMs: Math.round(results.reduce((s, r) => s + r.ms, 0) * 100) / 100,
  };

  console.log(JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
