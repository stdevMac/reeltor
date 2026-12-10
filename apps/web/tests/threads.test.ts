import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  agentProfile,
  conversations,
  db,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  users,
} from '@reeltor/db';
import {
  countPausedConversations,
  getConversationModeCounts,
  getConversationWithMessages,
  listConversationsForAgent,
  setConversationMode,
} from '../src/lib/threads';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedAgent(): Promise<{ userId: string }> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${rnd()}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'A',
    personalWhatsappE164: '+5491155555555',
  });
  return { userId: u.id };
}

async function seedListing(
  userId: string,
  opts: { isSample?: boolean } = {},
): Promise<string> {
  const [l] = await db
    .insert(listings)
    .values({
      userId,
      slug: `s-${rnd()}`,
      publicSlug: `pub-${rnd()}`,
      status: 'active',
      isSample: opts.isSample ?? false,
      addressFull: '742 Evergreen Terrace',
      neighborhood: 'Palermo',
      propertyType: 'apartment',
    })
    .returning();
  if (!l) throw new Error('listing seed failed');
  return l.id;
}

async function seedConversation(userId: string, listingId: string | null = null) {
  const [c] = await db
    .insert(conversations)
    .values({
      userId,
      listingId,
      buyerJid: `5491${rnd().slice(0, 6)}@s.whatsapp.net`,
      buyerName: 'Camila',
      buyerLocale: 'es',
      mode: 'auto',
      lastMessageAt: new Date(),
    })
    .returning();
  if (!c) throw new Error('conv seed failed');
  return c;
}

describe('threads', () => {
  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('listConversationsForAgent returns own threads, newest first', async () => {
    const { userId } = await seedAgent();
    const c1 = await seedConversation(userId);
    await new Promise((r) => setTimeout(r, 5));
    const c2 = await seedConversation(userId);
    const rows = await listConversationsForAgent(userId);
    expect(rows.map((r) => r.id)).toEqual([c2.id, c1.id]);
  });

  it('isolates conversations across users', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    await seedConversation(a.userId);
    await seedConversation(b.userId);
    expect(await listConversationsForAgent(a.userId)).toHaveLength(1);
    expect(await listConversationsForAgent(b.userId)).toHaveLength(1);
  });

  it('getConversationWithMessages returns the thread + ordered messages', async () => {
    const { userId } = await seedAgent();
    const conv = await seedConversation(userId);
    await db.insert(messages).values({
      conversationId: conv.id,
      direction: 'in',
      bodyText: 'first',
    });
    await new Promise((r) => setTimeout(r, 5));
    await db.insert(messages).values({
      conversationId: conv.id,
      direction: 'out',
      bodyText: 'second',
    });

    const detail = await getConversationWithMessages(userId, conv.id);
    expect(detail).not.toBeNull();
    expect(detail?.messages.map((m) => m.bodyText)).toEqual(['first', 'second']);
  });

  it('getConversationWithMessages refuses cross-user access', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const conv = await seedConversation(a.userId);
    expect(await getConversationWithMessages(b.userId, conv.id)).toBeNull();
  });

  it('getConversationWithMessages hides an owned non-demo sample conversation', async () => {
    const { userId } = await seedAgent();
    const sample = await seedListing(userId, { isSample: true });
    const conv = await seedConversation(userId, sample);

    expect(await getConversationWithMessages(userId, conv.id)).toBeNull();
  });

  it('getConversationWithMessages returns listing context for an intentional sample demo', async () => {
    const { userId } = await seedAgent();
    const sample = await seedListing(userId, { isSample: true });
    const conv = await seedConversation(userId, sample);
    await db
      .update(conversations)
      .set({ isDemo: true })
      .where(eq(conversations.id, conv.id));

    const detail = await getConversationWithMessages(userId, conv.id);

    expect(detail?.conversation.id).toBe(conv.id);
    expect(detail?.listing?.id).toBe(sample);
    expect(detail?.listing?.addressFull).toBe('742 Evergreen Terrace');
  });

  it('rejects conversations that reference another tenant listing', async () => {
    const owner = await seedAgent();
    const other = await seedAgent();
    const foreignReal = await seedListing(other.userId);
    const foreignSample = await seedListing(other.userId, { isSample: true });
    await expect(
      seedConversation(owner.userId, foreignReal),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
    await expect(
      seedConversation(owner.userId, foreignSample),
    ).rejects.toMatchObject({ cause: { code: '23514' } });
  });

  it('setConversationMode persists a mode change', async () => {
    const { userId } = await seedAgent();
    const conv = await seedConversation(userId);
    await setConversationMode(userId, conv.id, 'paused');
    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    expect(row?.mode).toBe('paused');
  });

  it('setConversationMode throws when not owned by user', async () => {
    const a = await seedAgent();
    const b = await seedAgent();
    const conv = await seedConversation(a.userId);
    await expect(
      setConversationMode(b.userId, conv.id, 'paused'),
    ).rejects.toThrow();
  });

  // FIX 2: opt-out is terminal + durable (CAN-SPAM). A crafted setModeAction
  // request must NOT be able to flip an opted_out thread back to auto and
  // resurrect the AI. Mirrors the state-machine's terminal treatment of
  // opted_out (only exit is the audited agent take-over).
  it('setConversationMode refuses to resurrect an opted_out thread to auto', async () => {
    const { userId } = await seedAgent();
    const conv = await seedConversation(userId);
    await setConversationMode(userId, conv.id, 'paused');
    // Make it terminal opted_out, then attempt the illegal resurrection.
    await db
      .update(conversations)
      .set({ mode: 'opted_out' })
      .where(eq(conversations.id, conv.id));

    await setConversationMode(userId, conv.id, 'auto');

    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    // Still terminal — the AI was NOT resurrected.
    expect(row?.mode).toBe('opted_out');
  });

  it('setConversationMode allows the audited opted_out → taken_over override', async () => {
    const { userId } = await seedAgent();
    const conv = await seedConversation(userId);
    await db
      .update(conversations)
      .set({ mode: 'opted_out' })
      .where(eq(conversations.id, conv.id));

    await setConversationMode(userId, conv.id, 'taken_over');

    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    expect(row?.mode).toBe('taken_over');
  });

  it('setConversationMode leaves normal transitions unaffected', async () => {
    const { userId } = await seedAgent();
    const conv = await seedConversation(userId);
    await setConversationMode(userId, conv.id, 'paused');
    await setConversationMode(userId, conv.id, 'auto');
    const [row] = await db
      .select()
      .from(conversations)
      .where(eq(conversations.id, conv.id));
    expect(row?.mode).toBe('auto');
  });

  // D-g (L50): free-text search must treat LIKE metacharacters (% _ \) as
  // literals so a query containing one doesn't silently over-match.
  it('listConversationsForAgent treats % in the query as a literal', async () => {
    const { userId } = await seedAgent();
    const [match] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: `5491${rnd().slice(0, 6)}@s.whatsapp.net`,
        buyerName: '50% Deposit',
        mode: 'auto',
        lastMessageAt: new Date(),
      })
      .returning();
    await db.insert(conversations).values({
      userId,
      buyerJid: `5491${rnd().slice(0, 6)}@s.whatsapp.net`,
      buyerName: '5000 Pesos Buyer',
      mode: 'auto',
      lastMessageAt: new Date(),
    });

    // "50%" must match ONLY the literal "50% Deposit" — without escaping, the
    // trailing % wildcard would also match "5000 Pesos Buyer".
    const rows = await listConversationsForAgent(userId, { q: '50%' });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(match!.id);
  });

  it('listConversationsForAgent treats _ in the query as a literal', async () => {
    const { userId } = await seedAgent();
    const [match] = await db
      .insert(conversations)
      .values({
        userId,
        buyerJid: `5491${rnd().slice(0, 6)}@s.whatsapp.net`,
        buyerName: 'a_b buyer',
        mode: 'auto',
        lastMessageAt: new Date(),
      })
      .returning();
    await db.insert(conversations).values({
      userId,
      buyerJid: `5491${rnd().slice(0, 6)}@s.whatsapp.net`,
      buyerName: 'axb buyer',
      mode: 'auto',
      lastMessageAt: new Date(),
    });

    const rows = await listConversationsForAgent(userId, { q: 'a_b' });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.id).toBe(match!.id);
  });

  it('listConversationsForAgent hides conversations on the onboarding sample listing', async () => {
    const { userId } = await seedAgent();
    const sample = await seedListing(userId, { isSample: true });
    const real = await seedListing(userId, { isSample: false });
    const sampleConv = await seedConversation(userId, sample);
    const realConv = await seedConversation(userId, real);
    // A conversation with NO listing (typical WhatsApp lead) must stay visible.
    const noListingConv = await seedConversation(userId, null);

    const rows = await listConversationsForAgent(userId);
    const ids = rows.map((r) => r.id).sort();
    expect(ids).toEqual([realConv.id, noListingConv.id].sort());
    expect(ids).not.toContain(sampleConv.id);
  });

  it('shows the intentional demo on its sample listing with title while hiding normal sample conversations', async () => {
    const { userId } = await seedAgent();
    const sample = await seedListing(userId, { isSample: true });
    const normalSampleConv = await seedConversation(userId, sample);
    const demo = await seedConversation(userId, sample);
    await db
      .update(conversations)
      .set({ isDemo: true })
      .where(eq(conversations.id, demo.id));

    const rows = await listConversationsForAgent(userId);

    expect(rows.map((row) => row.id)).toContain(demo.id);
    expect(rows.map((row) => row.id)).not.toContain(normalSampleConv.id);
    expect(rows.find((row) => row.id === demo.id)?.listingTitle).toBe(
      '742 Evergreen Terrace',
    );
  });

  it('keeps sample-demo list filters and counts coherent', async () => {
    const { userId } = await seedAgent();
    const sample = await seedListing(userId, { isSample: true });
    const hidden = await seedConversation(userId, sample);
    await setConversationMode(userId, hidden.id, 'paused');
    const demo = await seedConversation(userId, sample);
    await db
      .update(conversations)
      .set({ isDemo: true, mode: 'paused' })
      .where(eq(conversations.id, demo.id));

    const pausedRows = await listConversationsForAgent(userId, { mode: 'paused' });
    const counts = await getConversationModeCounts(userId);
    const paused = await countPausedConversations(userId);

    expect(pausedRows.map((row) => row.id)).toEqual([demo.id]);
    expect(counts.all).toBe(1);
    expect(counts.paused).toBe(1);
    expect(Number(paused.paused)).toBe(1);
  });

  it('getConversationModeCounts excludes sample-listing conversations but keeps no-listing ones', async () => {
    const { userId } = await seedAgent();
    const sample = await seedListing(userId, { isSample: true });
    await seedConversation(userId, sample); // sample, mode auto — must NOT count
    await seedConversation(userId, null); // no listing — counts
    const realConv = await seedConversation(userId, await seedListing(userId, { isSample: false }));
    await setConversationMode(userId, realConv.id, 'paused');

    const counts = await getConversationModeCounts(userId);
    expect(counts.all).toBe(2);
    expect(counts.auto).toBe(1);
    expect(counts.paused).toBe(1);
  });

  it('needs_agent filter combines awaiting_agent with legacy escalated rows', async () => {
    const { userId } = await seedAgent();
    const awaiting = await seedConversation(userId);
    const legacyEscalated = await seedConversation(userId);
    await seedConversation(userId);
    await setConversationMode(userId, awaiting.id, 'awaiting_agent');
    await setConversationMode(userId, legacyEscalated.id, 'escalated');

    const rows = await listConversationsForAgent(userId, { mode: 'needs_agent' });
    expect(rows.map((row) => row.id).sort()).toEqual(
      [awaiting.id, legacyEscalated.id].sort(),
    );

    const counts = await getConversationModeCounts(userId);
    expect(counts.awaiting_agent).toBe(1);
    expect(counts.escalated).toBe(1);
    expect(counts.needs_agent).toBe(2);
  });

  it('countPausedConversations excludes a paused sample-listing conversation', async () => {
    const { userId } = await seedAgent();
    const sample = await seedListing(userId, { isSample: true });
    const sampleConv = await seedConversation(userId, sample);
    await setConversationMode(userId, sampleConv.id, 'paused'); // sample paused — must NOT count
    const realConv = await seedConversation(userId, await seedListing(userId, { isSample: false }));
    await setConversationMode(userId, realConv.id, 'paused');
    await seedConversation(userId, null); // no-listing auto — counts as auto

    const { paused, auto } = await countPausedConversations(userId);
    expect(Number(paused)).toBe(1);
    expect(Number(auto)).toBe(1);
  });
});
