import { randomUUID } from 'node:crypto';
import { and, eq, or, sql } from 'drizzle-orm';
import {
  AssignedRecordCollisionError,
  agentProfile,
  conversations,
  db,
  leads,
  listings,
  lockWorkspaceTransition,
  messages,
  resolveWorkspaceScope,
  workspaceOrgId,
} from '@reeltor/db';
import type { Conversation } from '@reeltor/db';
import type { MarketCode } from './markets';

// IS-1: mirror of apps/wa-runner/src/transport/index.ts e164ToJid. Inlined to
// avoid a cross-workspace dependency from packages/listings on apps/wa-runner.
export function e164ToJid(e164: string): string {
  const digits = e164.replace(/^\+/, '').replace(/\s+/g, '');
  return `${digits}@s.whatsapp.net`;
}

export function isWellFormedE164(value: string): boolean {
  return /^\+?\d{6,15}$/.test(value.replace(/\s+/g, ''));
}

export interface CreateContactConversationInput {
  agentSlug: string;
  /** Authoritative parent identity. Prefer this over the legacy slug. */
  listingId?: string | null;
  listingSlug?: string | null;
  buyerName?: string | null;
  buyerLocale?: string | null;
  contactJid?: string | null;
  /**
   * IS-1: when the public contact form collects a phone, normalize it to a WA
   * JID and fold the message into an existing WhatsApp conversation if one
   * matches — instead of spawning a duplicate web-only thread.
   */
  buyerPhoneE164?: string | null;
  bodyText: string;
}

export interface ContactConversationResult {
  conversation: Conversation;
  messageId: string;
}

type ContactTransaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

export async function createContactConversation(
  input: CreateContactConversationInput,
): Promise<ContactConversationResult> {
  // Resolve the public slug only to discover the transition-lock actor. The
  // transaction revalidates the same mapping after taking that lock, before it
  // reads a listing/workspace root or writes a conversation/lead.
  const [actor] = await db
    .select({ userId: agentProfile.userId })
    .from(agentProfile)
    .where(eq(agentProfile.slug, input.agentSlug));
  if (!actor) throw new Error(`agent profile not found: ${input.agentSlug}`);

  return db.transaction(async (tx) => {
    await lockWorkspaceTransition(tx, actor.userId);
    return createContactConversationInTransaction(input, actor.userId, tx);
  });
}

async function createContactConversationInTransaction(
  input: CreateContactConversationInput,
  actorUserId: string,
  tx: ContactTransaction,
): Promise<ContactConversationResult> {
  const [agent] = await tx
    .select({ userId: agentProfile.userId })
    .from(agentProfile)
    .where(
      and(
        eq(agentProfile.slug, input.agentSlug),
        eq(agentProfile.userId, actorUserId),
      ),
    );
  if (!agent) {
    throw new Error(`agent profile not found: ${input.agentSlug}`);
  }

  let listingId: string | null = null;
  let orgId: string | null;
  if (input.listingId) {
    const [listing] = await tx
      .select({ id: listings.id, orgId: listings.orgId })
      .from(listings)
      .where(
        and(
          eq(listings.userId, agent.userId),
          eq(listings.id, input.listingId),
        ),
      );
    if (!listing) throw new Error('listing not found for agent');
    listingId = listing.id;
    orgId = listing.orgId;
  } else if (input.listingSlug) {
    const matching = await tx
      .select({ id: listings.id, orgId: listings.orgId })
      .from(listings)
      .where(
        and(
          eq(listings.userId, agent.userId),
          or(
            eq(listings.publicSlug, input.listingSlug),
            eq(listings.slug, input.listingSlug),
          ),
        ),
      )
      .limit(2);
    if (matching.length === 0) throw new Error('listing not found for agent');
    if (matching.length > 1) {
      throw new Error('listing identity is ambiguous; supply listingId');
    }
    listingId = matching[0]!.id;
    orgId = matching[0]!.orgId;
  } else {
    orgId = workspaceOrgId(await resolveWorkspaceScope(agent.userId, tx));
  }
  const conversationScope =
    orgId === null
      ? and(
          eq(conversations.userId, agent.userId),
          sql`${conversations.orgId} IS NULL`,
        )
      : and(
          eq(conversations.userId, agent.userId),
          eq(conversations.orgId, orgId),
        );

  const findAssignedConversation = async (
    candidateJid: string,
  ): Promise<Conversation | undefined> => {
    const [assigned] = await tx
      .select()
      .from(conversations)
      .where(and(conversationScope, eq(conversations.buyerJid, candidateJid)));
    if (assigned) return assigned;
    if (orgId !== null) {
      const [sameTeam] = await tx
        .select({ id: conversations.id })
        .from(conversations)
        .where(
          and(
            eq(conversations.orgId, orgId),
            eq(conversations.buyerJid, candidateJid),
          ),
        )
        .limit(1);
      if (sameTeam) {
        throw new AssignedRecordCollisionError('conversation', candidateJid);
      }
    }
    return undefined;
  };

  // IS-1: resolve the conversation JID. Priority:
  //   1. an explicit contactJid (already a WA JID)
  //   2. a well-formed phone -> WA JID, used only to reconcile to an existing
  //      WhatsApp thread; with no match it falls through to a web-only thread
  //   3. a synthetic web:<uuid> (a true web-only contact)
  let buyerJid: string;
  let isWebOnly = false;
  let existing: Conversation | undefined;
  if (input.contactJid) {
    buyerJid = input.contactJid;
    if (orgId !== null) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`public-contact:${orgId}:${buyerJid}`}, 0))`,
      );
    }
    existing = await findAssignedConversation(buyerJid);
  } else if (input.buyerPhoneE164 && isWellFormedE164(input.buyerPhoneE164)) {
    const phoneJid = e164ToJid(input.buyerPhoneE164);
    if (orgId !== null) {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(hashtextextended(${`public-contact:${orgId}:${phoneJid}`}, 0))`,
      );
    }
    existing = await findAssignedConversation(phoneJid);
    // Fold into the existing WhatsApp thread when one matches; otherwise this
    // is still a web-form contact with no live WA conversation, so open a
    // web_only thread rather than spawning a phantom WA conversation.
    if (existing) {
      buyerJid = phoneJid;
    } else {
      buyerJid = `web:${randomUUID()}`;
      isWebOnly = true;
    }
  } else {
    buyerJid = `web:${randomUUID()}`;
    isWebOnly = true;
  }
  if (existing && listingId !== null && existing.listingId !== listingId) {
    throw new Error('conversation identity is assigned to another listing');
  }

  const now = new Date();

  if (orgId !== null) {
    const [leadAssignedElsewhere] = await tx
      .select({ userId: leads.userId })
      .from(leads)
      .where(and(eq(leads.orgId, orgId), eq(leads.buyerJid, buyerJid)))
      .limit(1);
    if (
      leadAssignedElsewhere &&
      leadAssignedElsewhere.userId !== agent.userId
    ) {
      throw new AssignedRecordCollisionError('lead', buyerJid);
    }
  }
  let conversation: Conversation;
  if (existing) {
    const [updated] = await tx
      .update(conversations)
      .set({ lastMessageAt: now })
      .where(eq(conversations.id, existing.id))
      .returning();
    conversation = updated ?? existing;
  } else {
    // Web-only contacts use a fresh JID. An explicit contactJid may be
    // deterministic, but the assignment collision preflight above ensures it
    // cannot reuse another Team member's thread.
    const [created] = await tx
      .insert(conversations)
      .values({
        userId: agent.userId,
        orgId,
        listingId,
        buyerJid,
        buyerName: input.buyerName ?? null,
        buyerLocale: input.buyerLocale ?? null,
        mode: isWebOnly ? 'web_only' : 'auto',
        lastMessageAt: now,
      })
      .returning();
    if (!created) throw new Error('failed to create conversation');
    conversation = created;
  }

  const [message] = await tx
    .insert(messages)
    .values({
      conversationId: conversation.id,
      direction: 'in',
      senderJid: buyerJid,
      bodyText: input.bodyText,
      aiMeta: { source: 'public_site_contact' },
    })
    .returning();
  if (!message) throw new Error('failed to insert message');

  // Seed a soft lead so the agent sees the contact in their lead bank even
  // before the AI handler has run extraction. The wa-runner LeadExtractor
  // upserts richer preferences once more messages arrive.
  const leadValues = {
    userId: agent.userId,
    orgId: conversation.orgId,
    conversationId: conversation.id,
    buyerJid,
    preferences: {},
    state: 'soft' as const,
    lastUpdatedAt: now,
    // WS-6 / LS-1: a brand-new web contact is real activity — stamp
    // lastMessageAt so it reads HOT in the lead bank, not COLD.
    lastMessageAt: now,
  };
  const leadIdentity =
    conversation.orgId === null
      ? and(eq(leads.userId, agent.userId), sql`${leads.orgId} IS NULL`)
      : and(
          eq(leads.userId, agent.userId),
          eq(leads.orgId, conversation.orgId),
        );
  const [existingLead] = await tx
    .select({ id: leads.id })
    .from(leads)
    .where(and(leadIdentity, eq(leads.buyerJid, buyerJid)))
    .limit(1);
  if (existingLead) {
    await tx
      .update(leads)
      .set({
        conversationId: conversation.id,
        lastUpdatedAt: now,
        lastMessageAt: now,
      })
      .where(eq(leads.id, existingLead.id));
  } else {
    const [createdLead] = await tx
      .insert(leads)
      .values(leadValues)
      .onConflictDoNothing()
      .returning({ id: leads.id });
    if (!createdLead) {
      const [raceWinner] = await tx
        .select({ id: leads.id })
        .from(leads)
        .where(and(leadIdentity, eq(leads.buyerJid, buyerJid)))
        .limit(1);
      if (!raceWinner) {
        throw new AssignedRecordCollisionError('lead', buyerJid);
      }
      await tx
        .update(leads)
        .set({
          conversationId: conversation.id,
          lastUpdatedAt: now,
          lastMessageAt: now,
        })
        .where(eq(leads.id, raceWinner.id));
    }
  }

  return { conversation, messageId: message.id };
}

export async function getPublicAgentProfile(slug: string): Promise<{
  userId: string;
  slug: string;
  displayName: string;
  bio: string | null;
  specialty: string | null;
  city: string | null;
  avatarR2Key: string | null;
  // Intentional public surface (MISS-6) — when the agent has recorded a
  // voice sample, the public profile renders an <audio> preview so the
  // buyer hears the same voice their AI assistant clones.
  voiceSampleR2Key: string | null;
  languages: string[];
  // Workspace default market — public surfaces resolve area unit / currency
  // from the per-listing market first, falling back to this when a listing
  // has none set. Without it, /u listing cards default to the US ft²/USD
  // profile and render imperial for AR/BR listings.
  market: MarketCode | null;
  // Wave 5b — public trust signals.
  licenseNumber: string | null;
  areasServed: string[];
  instagramHandle: string | null;
  tiktokHandle: string | null;
  businessHours: string | null;
  timezone: string | null;
  webChatAiEnabled: boolean;
} | null> {
  const [row] = await db
    .select({
      userId: agentProfile.userId,
      slug: agentProfile.slug,
      displayName: agentProfile.displayName,
      bio: agentProfile.bio,
      specialty: agentProfile.specialty,
      city: agentProfile.city,
      avatarR2Key: agentProfile.avatarR2Key,
      voiceSampleR2Key: agentProfile.voiceSampleR2Key,
      languages: agentProfile.languages,
      market: agentProfile.market,
      licenseNumber: agentProfile.licenseNumber,
      areasServed: agentProfile.areasServed,
      instagramHandle: agentProfile.instagramHandle,
      tiktokHandle: agentProfile.tiktokHandle,
      businessHours: agentProfile.businessHours,
      timezone: agentProfile.timezone,
      webChatAiEnabled: agentProfile.webChatAiEnabled,
    })
    .from(agentProfile)
    .where(eq(agentProfile.slug, slug));
  return row ?? null;
}

// Find the agent whose CURRENT slug is `slug` OR who used to be at `slug`
// before renaming. Returns `{ canonicalSlug }` so callers can 301 the
// browser instead of 404ing every share-link the agent ever posted.
export async function resolveAgentSlugLookup(
  slug: string,
): Promise<{ canonicalSlug: string; movedFrom: boolean } | null> {
  const [active] = await db
    .select({ slug: agentProfile.slug })
    .from(agentProfile)
    .where(eq(agentProfile.slug, slug));
  if (active) return { canonicalSlug: active.slug, movedFrom: false };

  const [moved] = await db
    .select({ slug: agentProfile.slug })
    .from(agentProfile)
    .where(sql`${slug} = ANY(${agentProfile.previousSlugs})`);
  if (moved) return { canonicalSlug: moved.slug, movedFrom: true };

  return null;
}
