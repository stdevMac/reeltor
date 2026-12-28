import { and, eq, ne } from 'drizzle-orm';
import {
  agentCalendarConnections,
  calendarBusyBlocks,
  db,
  decryptSecretWithRotation,
  encryptSecret,
  listings,
  resolvePreviousSettingsEncryptionKeys,
  resolveSettingsEncryptionKey,
  viewingCalendarEvents,
  viewings,
} from '@reeltor/db';
import {
  getCalendarProvider,
  type BusyInterval,
  type CalendarProvider,
  type CalendarTokens,
} from '@reeltor/scheduling/calendar';

export interface SyncConnectionShape {
  id: string;
  userId: string;
  provider: string;
  externalCalendarId: string;
  readBusyEnabled: boolean;
  writeEventsEnabled: boolean;
}

export async function syncConnectionBusy(args: {
  connection: SyncConnectionShape;
  provider: CalendarProvider;
  tokens: CalendarTokens;
  now: Date;
  horizonDays: number;
  replaceBusyBlocks: (
    connectionId: string,
    userId: string,
    intervals: BusyInterval[],
  ) => Promise<void>;
}): Promise<number> {
  if (!args.connection.readBusyEnabled) return 0;
  const toUtc = new Date(
    args.now.getTime() + args.horizonDays * 24 * 60 * 60 * 1000,
  );
  const intervals = await args.provider.listBusy({
    tokens: args.tokens,
    calendarId: args.connection.externalCalendarId,
    fromUtc: args.now,
    toUtc,
  });
  await args.replaceBusyBlocks(
    args.connection.id,
    args.connection.userId,
    intervals,
  );
  return intervals.length;
}

export async function pushViewingEvent(args: {
  connection: SyncConnectionShape;
  provider: CalendarProvider;
  tokens: CalendarTokens;
  viewing: {
    id: string;
    startAt: Date;
    endAt: Date;
    status: string;
    buyerName: string | null;
    listingLabel: string | null;
  };
  existingEventId: string | null;
  recordMapping: (
    viewingId: string,
    connectionId: string,
    externalEventId: string,
    status: string,
  ) => Promise<void>;
}): Promise<void> {
  if (!args.connection.writeEventsEnabled) return;
  const terminal = ['cancelled', 'declined', 'expired'].includes(
    args.viewing.status,
  );
  if (terminal) {
    if (args.existingEventId) {
      await args.provider.deleteEvent({
        tokens: args.tokens,
        calendarId: args.connection.externalCalendarId,
        externalEventId: args.existingEventId,
      });
    }
    return;
  }
  const externalEventId = await args.provider.upsertEvent({
    tokens: args.tokens,
    calendarId: args.connection.externalCalendarId,
    event: {
      externalEventId: args.existingEventId,
      summary: args.viewing.listingLabel
        ? `Viewing: ${args.viewing.listingLabel}`
        : 'Viewing',
      description: args.viewing.buyerName
        ? `Buyer: ${args.viewing.buyerName}`
        : undefined,
      location: args.viewing.listingLabel ?? undefined,
      startUtc: args.viewing.startAt,
      endUtc: args.viewing.endAt,
      sourceId: args.viewing.id,
    },
  });
  await args.recordMapping(
    args.viewing.id,
    args.connection.id,
    externalEventId,
    args.viewing.status,
  );
}

function encryptionKey(): string {
  // Must match the web callback (api/calendar/google/callback) that encrypts
  // the tokens. The default stack only has AUTH_SECRET.
  return process.env.WA_AUTH_ENCRYPTION_KEY || resolveSettingsEncryptionKey();
}

export async function loadTokens(
  connection: {
    id: string;
    provider: string;
    accessTokenEncrypted: string | null;
    refreshTokenEncrypted: string | null;
    tokenExpiresAt: Date | null;
  },
  provider: CalendarProvider,
): Promise<CalendarTokens | null> {
  if (!connection.accessTokenEncrypted) return null;
  const key = encryptionKey();
  // After a key change, the hourly refresh below stores both tokens under the
  // current key.
  const previousKeys = resolvePreviousSettingsEncryptionKeys();
  const decrypt = (value: string) =>
    decryptSecretWithRotation(value, key, previousKeys);
  let accessToken = decrypt(connection.accessTokenEncrypted);
  let refreshToken = connection.refreshTokenEncrypted
    ? decrypt(connection.refreshTokenEncrypted)
    : null;
  let expiresAt = connection.tokenExpiresAt;
  const needsRefresh =
    !expiresAt || expiresAt.getTime() <= Date.now() + 60_000;
  if (needsRefresh) {
    if (!refreshToken) return null;
    const refreshed = await provider.refresh(refreshToken);
    if (!refreshed) {
      await db
        .update(agentCalendarConnections)
        .set({
          accessTokenEncrypted: null,
          refreshTokenEncrypted: null,
          tokenExpiresAt: null,
          lastSyncError: 'revoked',
          updatedAt: new Date(),
        })
        .where(eq(agentCalendarConnections.id, connection.id));
      return null;
    }
    accessToken = refreshed.accessToken;
    refreshToken = refreshed.refreshToken ?? refreshToken;
    expiresAt = refreshed.expiresAt;
    await db
      .update(agentCalendarConnections)
      .set({
        accessTokenEncrypted: encryptSecret(accessToken, key),
        refreshTokenEncrypted: refreshToken
          ? encryptSecret(refreshToken, key)
          : null,
        tokenExpiresAt: expiresAt,
        updatedAt: new Date(),
      })
      .where(eq(agentCalendarConnections.id, connection.id));
  }
  return { accessToken, refreshToken, expiresAt };
}

async function replaceBusyBlocksDb(
  connectionId: string,
  userId: string,
  intervals: BusyInterval[],
): Promise<void> {
  await db.transaction(async (tx) => {
    await tx
      .delete(calendarBusyBlocks)
      .where(eq(calendarBusyBlocks.connectionId, connectionId));
    if (intervals.length === 0) return;
    await tx.insert(calendarBusyBlocks).values(
      intervals.map((i) => ({
        userId,
        connectionId,
        startAt: i.startUtc,
        endAt: i.endUtc,
      })),
    );
  });
}

async function recordMappingDb(
  viewingId: string,
  connectionId: string,
  externalEventId: string,
  status: string,
): Promise<void> {
  await db
    .insert(viewingCalendarEvents)
    .values({
      viewingId,
      connectionId,
      externalEventId,
      syncedStatus: status,
      syncedAt: new Date(),
    })
    .onConflictDoUpdate({
      target: [
        viewingCalendarEvents.viewingId,
        viewingCalendarEvents.connectionId,
      ],
      set: {
        externalEventId,
        syncedStatus: status,
        syncedAt: new Date(),
      },
    });
}

/** Agents can open booking this far ahead, so busy time must cover all of it. */
const MAX_BOOKING_HORIZON_DAYS = 90;

/** Iterate every connection; one failure never stalls the rest. */
export async function runCalendarSync(args: {
  now?: Date;
  horizonDays?: number;
}): Promise<number> {
  const now = args.now ?? new Date();
  const horizonDays = args.horizonDays ?? MAX_BOOKING_HORIZON_DAYS;
  const connections = await db.select().from(agentCalendarConnections);
  let n = 0;
  for (const conn of connections) {
    const provider = getCalendarProvider(conn.provider);
    if (!provider) continue;
    try {
      const tokens = await loadTokens(conn, provider);
      if (!tokens) continue;
      await syncConnectionBusy({
        connection: {
          id: conn.id,
          userId: conn.userId,
          provider: conn.provider,
          externalCalendarId: conn.externalCalendarId,
          readBusyEnabled: conn.readBusyEnabled,
          writeEventsEnabled: conn.writeEventsEnabled,
        },
        provider,
        tokens,
        now,
        horizonDays,
        replaceBusyBlocks: replaceBusyBlocksDb,
      });
      await db
        .update(agentCalendarConnections)
        .set({
          lastSyncAt: now,
          lastSyncError: null,
          updatedAt: now,
        })
        .where(eq(agentCalendarConnections.id, conn.id));
      n += 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await db
        .update(agentCalendarConnections)
        .set({
          lastSyncError: message.slice(0, 500),
          updatedAt: now,
        })
        .where(eq(agentCalendarConnections.id, conn.id));
      console.error('[calendar-sync] connection failed', {
        connectionId: conn.id,
        err: message,
      });
    }
  }
  return n;
}

/**
 * Push one viewing's state into every write-enabled connection for its owner,
 * and take it out of the calendar of a colleague who had it before.
 */
export async function runCalendarEventSync(viewingId: string): Promise<void> {
  const [viewing] = await db
    .select({
      id: viewings.id,
      userId: viewings.userId,
      startAt: viewings.startAt,
      endAt: viewings.endAt,
      status: viewings.status,
      buyerName: viewings.buyerName,
      listingId: viewings.listingId,
    })
    .from(viewings)
    .where(eq(viewings.id, viewingId))
    .limit(1);
  if (!viewing) return;
  const [listing] = viewing.listingId
    ? await db
        .select({ label: listings.addressPublicPart })
        .from(listings)
        .where(eq(listings.id, viewing.listingId))
        .limit(1)
    : [{ label: null as string | null }];
  const connections = await db
    .select()
    .from(agentCalendarConnections)
    .where(
      and(
        eq(agentCalendarConnections.userId, viewing.userId),
        eq(agentCalendarConnections.writeEventsEnabled, true),
      ),
    );
  for (const conn of connections) {
    const provider = getCalendarProvider(conn.provider);
    if (!provider) continue;
    const tokens = await loadTokens(conn, provider);
    if (!tokens) continue;
    const [existing] = await db
      .select({ externalEventId: viewingCalendarEvents.externalEventId })
      .from(viewingCalendarEvents)
      .where(
        and(
          eq(viewingCalendarEvents.viewingId, viewing.id),
          eq(viewingCalendarEvents.connectionId, conn.id),
        ),
      )
      .limit(1);
    await pushViewingEvent({
      connection: {
        id: conn.id,
        userId: conn.userId,
        provider: conn.provider,
        externalCalendarId: conn.externalCalendarId,
        readBusyEnabled: conn.readBusyEnabled,
        writeEventsEnabled: conn.writeEventsEnabled,
      },
      provider,
      tokens,
      viewing: {
        id: viewing.id,
        startAt: viewing.startAt,
        endAt: viewing.endAt,
        status: viewing.status,
        buyerName: viewing.buyerName,
        listingLabel: listing?.label ?? null,
      },
      existingEventId: existing?.externalEventId ?? null,
      recordMapping: recordMappingDb,
    });
  }

  const before = await db
    .select({ event: viewingCalendarEvents, conn: agentCalendarConnections })
    .from(viewingCalendarEvents)
    .innerJoin(
      agentCalendarConnections,
      eq(agentCalendarConnections.id, viewingCalendarEvents.connectionId),
    )
    .where(
      and(
        eq(viewingCalendarEvents.viewingId, viewing.id),
        ne(agentCalendarConnections.userId, viewing.userId),
      ),
    );
  for (const { event, conn } of before) {
    const provider = getCalendarProvider(conn.provider);
    if (!provider) continue;
    const tokens = await loadTokens(conn, provider);
    if (!tokens) continue;
    await provider.deleteEvent({
      tokens,
      calendarId: conn.externalCalendarId,
      externalEventId: event.externalEventId,
    });
    await db
      .delete(viewingCalendarEvents)
      .where(eq(viewingCalendarEvents.id, event.id));
  }
}

