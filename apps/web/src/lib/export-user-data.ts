/**
 * Portable user-data export (GDPR/CCPA "right to portability").
 */

import { eq, inArray, or } from 'drizzle-orm';
import {
  accounts,
  agentProfile,
  assistantEscalations,
  availabilityWindows,
  availabilityOverrides,
  agentCalendarConnections,
  calendarBusyBlocks,
  viewingFlowSessions,
  briefingSends,
  conversationReads,
  conversations,
  db,
  jobSteps,
  leads,
  listingEvents,
  listingImports,
  listingPhotos,
  mediaAiDisclosures,
  listings,
  marketingBrandMemory,
  marketingEvents,
  marketingGenerationLocks,
  marketingPostAssets,
  marketingPosts,
  leadEvents,
  matchScores,
  messages,
  opsAssistantFeedback,
  opsAssistantMessages,
  opsAssistantThreads,
  opsAssistantToolCalls,
  schedulingSettings,
  sessions,
  users,
  videoEvents,
  videos,
  viewings,
  whatsappSessions,
} from '@reeltor/db';
import { USER_DATA_INVENTORY } from '@/lib/user-data-inventory';

export const EXPORT_SCHEMA_VERSION = 2 as const;

export interface MediaManifestEntry {
  kind: NonNullable<
    (typeof USER_DATA_INVENTORY)[number]['objectKeys']
  > | string;
  key: string;
  url: string | null;
}

export interface UserDataExportV2 {
  schemaVersion: 2;
  exportedAt: string;
  account: unknown;
  listings: unknown;
  conversations: unknown;
  marketing: unknown;
  assistants: unknown;
  scheduling: unknown;
  analytics: unknown;
  mediaManifest: MediaManifestEntry[];
  [exportKey: string]: unknown;
}

const ACCOUNT_SECRET_KEYS = new Set([
  'access_token',
  'refresh_token',
  'id_token',
  'session_state',
]);

function publicMediaUrl(key: string): string | null {
  const base = process.env.R2_PUBLIC_BASE_URL;
  if (!base) return null;
  const path = key
    .replace(/^\/+/, '')
    .split('/')
    .map(encodeURIComponent)
    .join('/');
  return `${base.replace(/\/+$/, '')}/${path}`;
}

function pushManifest(
  out: MediaManifestEntry[],
  kind: MediaManifestEntry['kind'],
  key: string | null | undefined,
): void {
  if (!key) return;
  out.push({ kind, key, url: publicMediaUrl(key) });
}

function redactAccountRow<T extends Record<string, unknown>>(row: T): T {
  const out = { ...row };
  for (const k of ACCOUNT_SECRET_KEYS) {
    if (k in out && out[k] != null) {
      (out as Record<string, unknown>)[k] = '[redacted]';
    }
  }
  return out;
}

function redactSessionRow<T extends { sessionToken?: string }>(row: T): T {
  return { ...row, sessionToken: '[redacted]' };
}

export function toJsonSafe(value: unknown): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === 'bigint') return Number(value);
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(toJsonSafe);
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = toJsonSafe(v);
    }
    return out;
  }
  return value;
}

export function buildExportFilename(args: {
  slugOrUserId: string;
  exportedAt: Date;
  schemaVersion?: number;
}): string {
  const safeSlug = args.slugOrUserId.replace(/[^a-z0-9-]/gi, '_');
  const day = args.exportedAt.toISOString().slice(0, 10);
  const v = args.schemaVersion ?? EXPORT_SCHEMA_VERSION;
  return `reeltor-export-v${v}-${safeSlug}-${day}.json`;
}

export async function exportUserData(userId: string): Promise<UserDataExportV2> {
  const exportedAt = new Date();

  const body = await db.transaction(
    async (tx) => {
      const [userRow] = await tx
        .select()
        .from(users)
        .where(eq(users.id, userId));
      if (!userRow) {
        throw new Error(`exportUserData: user ${userId} not found`);
      }

      const [
        accountRows,
        sessionRows,
        profileRows,
        listingRows,
        listingEventRows,
        importRows,
        videoRows,
        conversationRows,
        leadRows,
        viewingRows,
        schedulingRows,
        availabilityRows,
        availabilityOverrideRows,
        calendarConnectionRows,
        calendarBusyRows,
        viewingFlowSessionRows,
        whatsappSessionRows,
        marketingPostRows,
        marketingEventRows,
        brandMemoryRows,
        generationLockRows,
        opsThreadRows,
        opsMessageRows,
        opsToolCallRows,
        opsFeedbackRows,
        briefingRows,
        escalationRows,
        mediaAiDisclosureRows,
      ] = await Promise.all([
        tx.select().from(accounts).where(eq(accounts.userId, userId)),
        tx.select().from(sessions).where(eq(sessions.userId, userId)),
        tx.select().from(agentProfile).where(eq(agentProfile.userId, userId)),
        tx.select().from(listings).where(eq(listings.userId, userId)),
        tx.select().from(listingEvents).where(eq(listingEvents.userId, userId)),
        tx
          .select()
          .from(listingImports)
          .where(eq(listingImports.userId, userId)),
        tx.select().from(videos).where(eq(videos.userId, userId)),
        tx.select().from(conversations).where(eq(conversations.userId, userId)),
        tx.select().from(leads).where(eq(leads.userId, userId)),
        tx.select().from(viewings).where(eq(viewings.userId, userId)),
        tx
          .select()
          .from(schedulingSettings)
          .where(eq(schedulingSettings.userId, userId)),
        tx
          .select()
          .from(availabilityWindows)
          .where(eq(availabilityWindows.userId, userId)),
        tx
          .select()
          .from(availabilityOverrides)
          .where(eq(availabilityOverrides.userId, userId)),
        tx
          .select({
            id: agentCalendarConnections.id,
            provider: agentCalendarConnections.provider,
            accountEmail: agentCalendarConnections.accountEmail,
            readBusyEnabled: agentCalendarConnections.readBusyEnabled,
            writeEventsEnabled: agentCalendarConnections.writeEventsEnabled,
            lastSyncAt: agentCalendarConnections.lastSyncAt,
            lastSyncError: agentCalendarConnections.lastSyncError,
            createdAt: agentCalendarConnections.createdAt,
            updatedAt: agentCalendarConnections.updatedAt,
          })
          .from(agentCalendarConnections)
          .where(eq(agentCalendarConnections.userId, userId)),
        tx
          .select()
          .from(calendarBusyBlocks)
          .where(eq(calendarBusyBlocks.userId, userId)),
        tx
          .select()
          .from(viewingFlowSessions)
          .where(eq(viewingFlowSessions.userId, userId)),
        tx
          .select({
            id: whatsappSessions.id,
            workJid: whatsappSessions.workJid,
            kapsoCustomerId: whatsappSessions.kapsoCustomerId,
            phoneNumberId: whatsappSessions.phoneNumberId,
            displayPhoneNumber: whatsappSessions.displayPhoneNumber,
            connectionType: whatsappSessions.connectionType,
            lastConnectedAt: whatsappSessions.lastConnectedAt,
            lastDisconnectReason: whatsappSessions.lastDisconnectReason,
            createdAt: whatsappSessions.createdAt,
            updatedAt: whatsappSessions.updatedAt,
          })
          .from(whatsappSessions)
          .where(eq(whatsappSessions.userId, userId)),
        tx
          .select()
          .from(marketingPosts)
          .where(eq(marketingPosts.userId, userId)),
        tx
          .select()
          .from(marketingEvents)
          .where(eq(marketingEvents.userId, userId)),
        tx
          .select()
          .from(marketingBrandMemory)
          .where(eq(marketingBrandMemory.userId, userId)),
        tx
          .select()
          .from(marketingGenerationLocks)
          .where(eq(marketingGenerationLocks.userId, userId)),
        tx
          .select()
          .from(opsAssistantThreads)
          .where(eq(opsAssistantThreads.userId, userId)),
        tx
          .select()
          .from(opsAssistantMessages)
          .where(eq(opsAssistantMessages.userId, userId)),
        tx
          .select()
          .from(opsAssistantToolCalls)
          .where(eq(opsAssistantToolCalls.userId, userId)),
        tx
          .select()
          .from(opsAssistantFeedback)
          .where(eq(opsAssistantFeedback.userId, userId)),
        tx.select().from(briefingSends).where(eq(briefingSends.userId, userId)),
        tx
          .select()
          .from(assistantEscalations)
          .where(eq(assistantEscalations.userId, userId)),
        tx
          .select()
          .from(mediaAiDisclosures)
          .where(eq(mediaAiDisclosures.userId, userId)),
      ]);

      const listingIds = listingRows.map((l) => l.id);
      const conversationIds = conversationRows.map((c) => c.id);
      const videoIds = videoRows.map((v) => v.id);
      const leadIds = leadRows.map((l) => l.id);
      const marketingPostIds = marketingPostRows.map((p) => p.id);

      const [
        photoRows,
        messageRows,
        conversationReadRows,
        videoEventRows,
        jobStepRows,
        matchScoreRows,
        leadEventRows,
        marketingAssetRows,
      ] = await Promise.all([
        listingIds.length
          ? tx
              .select()
              .from(listingPhotos)
              .where(inArray(listingPhotos.listingId, listingIds))
          : Promise.resolve([]),
        conversationIds.length
          ? tx
              .select()
              .from(messages)
              .where(inArray(messages.conversationId, conversationIds))
          : Promise.resolve([]),
        conversationIds.length
          ? tx
              .select()
              .from(conversationReads)
              .where(
                or(
                  eq(conversationReads.userId, userId),
                  inArray(conversationReads.conversationId, conversationIds),
                ),
              )
          : Promise.resolve([]),
        videoIds.length
          ? tx
              .select()
              .from(videoEvents)
              .where(inArray(videoEvents.videoId, videoIds))
          : Promise.resolve([]),
        videoIds.length
          ? tx
              .select()
              .from(jobSteps)
              .where(inArray(jobSteps.videoId, videoIds))
          : Promise.resolve([]),
        listingIds.length || leadIds.length
          ? tx
              .select()
              .from(matchScores)
              .where(
                listingIds.length && leadIds.length
                  ? or(
                      inArray(matchScores.listingId, listingIds),
                      inArray(matchScores.leadId, leadIds),
                    )
                  : listingIds.length
                    ? inArray(matchScores.listingId, listingIds)
                    : inArray(matchScores.leadId, leadIds),
              )
          : Promise.resolve([]),
        leadIds.length
          ? tx
              .select()
              .from(leadEvents)
              .where(inArray(leadEvents.leadId, leadIds))
          : Promise.resolve([]),
        marketingPostIds.length
          ? tx
              .select()
              .from(marketingPostAssets)
              .where(inArray(marketingPostAssets.postId, marketingPostIds))
          : Promise.resolve([]),
      ]);

      const mediaManifest: MediaManifestEntry[] = [];
      pushManifest(mediaManifest, 'profile-assets', userRow.brandLogoR2Key);
      for (const p of profileRows) {
        pushManifest(mediaManifest, 'profile-assets', p.avatarR2Key);
        pushManifest(mediaManifest, 'profile-assets', p.voiceSampleR2Key);
      }
      for (const photo of photoRows) {
        pushManifest(mediaManifest, 'listing-photos', photo.r2Key);
        pushManifest(mediaManifest, 'listing-photos', photo.touchedUpR2Key);
      }
      for (const imp of importRows) {
        for (const p of imp.payload?.downloadedPhotos ?? []) {
          pushManifest(mediaManifest, 'listing-photos', p?.r2Key);
        }
      }
      for (const v of videoRows) {
        pushManifest(mediaManifest, 'video-assets', v.outputMasterR2Key);
        pushManifest(mediaManifest, 'video-assets', v.outputPortraitR2Key);
        pushManifest(mediaManifest, 'video-assets', v.r2Key9x16);
        pushManifest(mediaManifest, 'video-assets', v.r2Key1x1);
        for (const k of v.sourcePhotos ?? []) {
          pushManifest(mediaManifest, 'video-assets', k);
        }
      }
      for (const mp of marketingPostRows) {
        pushManifest(mediaManifest, 'marketing-assets', mp.heroPhotoR2Key);
        pushManifest(mediaManifest, 'marketing-assets', mp.r2Key1x1);
        pushManifest(mediaManifest, 'marketing-assets', mp.r2Key9x16);
      }
      for (const a of marketingAssetRows) {
        pushManifest(mediaManifest, 'marketing-assets', a.r2Key);
      }
      for (const m of messageRows) {
        const r2 =
          m.media && typeof m.media.r2Key === 'string' ? m.media.r2Key : null;
        pushManifest(mediaManifest, 'wa-message-json', r2);
      }
      const seen = new Set<string>();
      const dedupedManifest = mediaManifest.filter((e) => {
        const id = `${e.kind}\0${e.key}`;
        if (seen.has(id)) return false;
        seen.add(id);
        return true;
      });

      const userExport = {
        id: userRow.id,
        email: userRow.email,
        emailVerified: userRow.emailVerified,
        name: userRow.name,
        image: userRow.image,
        locale: userRow.locale,
        brandName: userRow.brandName,
        brandLogoR2Key: userRow.brandLogoR2Key,
        firstLeadCelebratedAt: userRow.firstLeadCelebratedAt,
        marketingOptOutAt: userRow.marketingOptOutAt,
        isDemo: userRow.isDemo,
        createdAt: userRow.createdAt,
      };

      const safeAccounts = accountRows.map((r) =>
        redactAccountRow(r as unknown as Record<string, unknown>),
      );
      const safeSessions = sessionRows.map((r) => redactSessionRow(r));

      const flat = {
        user: userExport,
        accounts: safeAccounts,
        sessions: safeSessions,
        agentProfile: profileRows[0] ?? null,
        listings: listingRows,
        listingPhotos: photoRows,
        mediaAiDisclosures: mediaAiDisclosureRows,
        listingEvents: listingEventRows,
        listingImports: importRows,
        videos: videoRows,
        jobSteps: jobStepRows,
        videoEvents: videoEventRows,
        conversations: conversationRows,
        messages: messageRows,
        conversationReads: conversationReadRows,
        leads: leadRows,
        matchScores: matchScoreRows,
        leadEvents: leadEventRows,
        viewings: viewingRows,
        schedulingSettings: schedulingRows[0] ?? null,
        availabilityWindows: availabilityRows,
        availabilityOverrides: availabilityOverrideRows,
        agentCalendarConnections: calendarConnectionRows,
        calendarBusyBlocks: calendarBusyRows,
        viewingFlowSessions: viewingFlowSessionRows,
        whatsappSessions: whatsappSessionRows,
        marketingPosts: marketingPostRows,
        marketingPostAssets: marketingAssetRows,
        marketingEvents: marketingEventRows,
        marketingBrandMemory: brandMemoryRows[0] ?? null,
        marketingGenerationLocks: generationLockRows,
        opsAssistantThreads: opsThreadRows,
        opsAssistantMessages: opsMessageRows,
        opsAssistantToolCalls: opsToolCallRows,
        opsAssistantFeedback: opsFeedbackRows,
        briefingSends: briefingRows,
        assistantEscalations: escalationRows,
      };

      const grouped = {
        account: {
          user: flat.user,
          accounts: flat.accounts,
          sessions: flat.sessions,
          agentProfile: flat.agentProfile,
        },
        listings: {
          listings: flat.listings,
          listingPhotos: flat.listingPhotos,
          mediaAiDisclosures: flat.mediaAiDisclosures,
          listingEvents: flat.listingEvents,
          listingImports: flat.listingImports,
          videos: flat.videos,
          jobSteps: flat.jobSteps,
          videoEvents: flat.videoEvents,
        },
        conversations: {
          conversations: flat.conversations,
          messages: flat.messages,
          conversationReads: flat.conversationReads,
          leads: flat.leads,
          matchScores: flat.matchScores,
          leadEvents: flat.leadEvents,
          viewings: flat.viewings,
        },
        marketing: {
          marketingPosts: flat.marketingPosts,
          marketingPostAssets: flat.marketingPostAssets,
          marketingEvents: flat.marketingEvents,
          marketingBrandMemory: flat.marketingBrandMemory,
          marketingGenerationLocks: flat.marketingGenerationLocks,
        },
        assistants: {
          opsAssistantThreads: flat.opsAssistantThreads,
          opsAssistantMessages: flat.opsAssistantMessages,
          opsAssistantToolCalls: flat.opsAssistantToolCalls,
          opsAssistantFeedback: flat.opsAssistantFeedback,
          assistantEscalations: flat.assistantEscalations,
        },
        scheduling: {
          schedulingSettings: flat.schedulingSettings,
          availabilityWindows: flat.availabilityWindows,
          availabilityOverrides: flat.availabilityOverrides,
          agentCalendarConnections: flat.agentCalendarConnections,
          calendarBusyBlocks: flat.calendarBusyBlocks,
          viewingFlowSessions: flat.viewingFlowSessions,
          whatsappSessions: flat.whatsappSessions,
        },
        analytics: {
          briefingSends: flat.briefingSends,
          listingEvents: flat.listingEvents,
          videoEvents: flat.videoEvents,
          marketingEvents: flat.marketingEvents,
        },
      };

      return {
        schemaVersion: EXPORT_SCHEMA_VERSION,
        exportedAt: exportedAt.toISOString(),
        ...grouped,
        ...flat,
        mediaManifest: dedupedManifest,
      } satisfies UserDataExportV2;
    },
    { isolationLevel: 'repeatable read' },
  );

  return toJsonSafe(body) as UserDataExportV2;
}

export function inventoryExportKeys(): string[] {
  return USER_DATA_INVENTORY.map((e) => e.exportKey);
}

export function serializeExport(body: UserDataExportV2): string {
  return JSON.stringify(
    body,
    (_k, v) => (typeof v === 'bigint' ? Number(v) : v),
    2,
  );
}
