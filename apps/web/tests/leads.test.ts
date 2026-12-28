import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { AssignedRecordCollisionError, agentProfile, conversations, db, leads, listings, mergeLeads, messages, organizations, orgMembers, users } from '@reeltor/db';
import {
  queryLeads,
  getLead,
  getLeadEnrichments,
  upsertLead,
  PAGE_SIZE,
  type LeadCursor,
} from '../src/lib/leads';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

afterEach(async () => {
  await db.delete(leads);
  await db.delete(conversations);
  await db.update(users).set({ activeOrgId: null });
  await db.delete(orgMembers);
  await db.delete(organizations);
});

async function seedAgent(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${rnd()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  await db.insert(agentProfile).values({
    userId: u.id,
    slug: `agent-${rnd()}`,
    displayName: 'A',
    personalWhatsappE164: '+5491155555555',
  });
  return u.id;
}

async function seedConversation(
  userId: string,
  buyerJid: string,
  buyerName: string | null,
  listingId: string | null = null,
): Promise<string> {
  const [conv] = await db
    .insert(conversations)
    .values({ userId, buyerJid, buyerName, listingId, mode: 'auto', lastMessageAt: new Date() })
    .returning();
  if (!conv) throw new Error('conv seed failed');
  return conv.id;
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

describe('leads', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  it('upsertLead inserts a new lead and returns it', async () => {
    const userId = await seedAgent();
    const row = await upsertLead({
      userId,
      conversationId: null,
      buyerJid: '5491111@s.whatsapp.net',
      preferences: { beds: 2, neighborhoods: ['Recoleta'] },
      state: 'qualified',
    });
    expect(row.userId).toBe(userId);
    expect(row.preferences?.beds).toBe(2);
    expect(row.state).toBe('qualified');
  });

  it('an imported contact is not shown as a buyer who just wrote', async () => {
    const userId = await seedAgent();
    const lead = await upsertLead({
      userId,
      conversationId: null,
      buyerJid: '5491122223333@s.whatsapp.net',
      preferences: { source: 'import' },
      state: 'soft',
    });
    expect(lead.lastMessageAt).toBeNull();
  });

  it('writes to the lead a merged contact now lives on', async () => {
    const userId = await seedAgent();
    const add = (buyerJid: string, preferences = {}) =>
      upsertLead({ userId, conversationId: null, buyerJid, preferences, state: 'soft' });
    const survivor = await add('a@s.whatsapp.net');
    const merged = await add('b@s.whatsapp.net');
    await mergeLeads({ survivorId: survivor.id, mergedId: merged.id, actorUserId: userId });
    const updated = await add('b@s.whatsapp.net', { agentNotes: 'Wants a garage' });
    expect(updated.id).toBe(survivor.id);
    expect(updated.preferences.agentNotes).toBe('Wants a garage');
  });

  it('upsertLead updates on (userId, buyerJid) conflict', async () => {
    const userId = await seedAgent();
    await upsertLead({
      userId,
      conversationId: null,
      buyerJid: 'same@s.whatsapp.net',
      preferences: { beds: 2 },
      state: 'soft',
    });
    const updated = await upsertLead({
      userId,
      conversationId: null,
      buyerJid: 'same@s.whatsapp.net',
      preferences: { beds: 3, neighborhoods: ['Palermo'] },
      state: 'qualified',
    });
    expect(updated.preferences?.beds).toBe(3);
    expect(updated.preferences?.neighborhoods).toEqual(['Palermo']);
    expect(updated.state).toBe('qualified');
    expect((await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: null })).rows).toHaveLength(1);
  });

  it('keeps a teammate’s messages out of the list when only the assigned agent may read them', async () => {
    const ownerId = await seedAgent();
    const memberId = await seedAgent();
    const orgId = randomUUID();
    await db.insert(organizations).values({
      id: orgId,
      ownerUserId: ownerId,
      name: 'Private threads',
      slug: `private-threads-${orgId}`,
      clientVisibility: 'assigned',
    });
    await db.insert(orgMembers).values([
      { orgId, userId: ownerId, role: 'manager', status: 'active' },
      { orgId, userId: memberId, role: 'agent', status: 'active' },
    ]);
    await db
      .update(users)
      .set({ activeOrgId: orgId })
      .where(inArray(users.id, [ownerId, memberId]));
    const [conv] = await db
      .insert(conversations)
      .values({ userId: memberId, orgId, buyerJid: 'private@s.whatsapp.net', mode: 'auto' })
      .returning();
    await db
      .insert(messages)
      .values({ conversationId: conv!.id, direction: 'in', bodyText: 'private text' });
    const [lead] = await db
      .insert(leads)
      .values({ userId: memberId, orgId, buyerJid: conv!.buyerJid, conversationId: conv!.id })
      .returning();

    expect((await getLeadEnrichments(ownerId, [lead!])).get(lead!.id)).toMatchObject({
      lastMessagePreview: null,
      canOpenConversation: false,
    });
    expect((await getLeadEnrichments(memberId, [lead!])).get(lead!.id)).toMatchObject({
      lastMessagePreview: 'private text',
      canOpenConversation: true,
    });
  });

  it('does not merge a Team lead assigned to another agent', async () => {
    const ownerId = await seedAgent();
    const memberId = await seedAgent();
    const orgId = randomUUID();
    await db.insert(organizations).values({
      id: orgId,
      ownerUserId: ownerId,
      name: 'Lead assignment Team',
      slug: `lead-assignment-${orgId}`,
    });
    await db.insert(orgMembers).values([
      { orgId, userId: ownerId, role: 'manager', status: 'active' },
      { orgId, userId: memberId, role: 'agent', status: 'active' },
    ]);
    await db
      .update(users)
      .set({ activeOrgId: orgId })
      .where(inArray(users.id, [ownerId, memberId]));
    await db.insert(leads).values({
      userId: ownerId,
      orgId,
      buyerJid: 'assigned@s.whatsapp.net',
      preferences: { beds: 2 },
      state: 'qualified',
    });

    await expect(
      upsertLead({
        userId: memberId,
        conversationId: null,
        buyerJid: 'assigned@s.whatsapp.net',
        preferences: { beds: 5 },
        state: 'soft',
      }),
    ).rejects.toBeInstanceOf(AssignedRecordCollisionError);

    const [assigned] = await db
      .select()
      .from(leads)
      .where(eq(leads.buyerJid, 'assigned@s.whatsapp.net'));
    expect(assigned?.userId).toBe(ownerId);
    expect(assigned?.preferences.beds).toBe(2);
  });

  it('queryLeads returns newest first', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: {}, state: 'soft' });
    await new Promise((r) => setTimeout(r, 5));
    await upsertLead({ userId, conversationId: null, buyerJid: 'b@s.whatsapp.net', preferences: {}, state: 'soft' });
    const page = await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid)).toEqual(['b@s.whatsapp.net', 'a@s.whatsapp.net']);
  });

  it('queryLeads matches neighborhoods and notes substring-wise', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: { neighborhoods: ['Recoleta', 'Palermo'], beds: 2 }, state: 'qualified' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'b@s.whatsapp.net', preferences: { neighborhoods: ['Pinheiros'], notes: 'budget 250k cash' }, state: 'qualified' });
    const recoleta = await queryLeads(userId, { q: 'recoleta', filters: {}, sort: 'recency', cursor: null });
    expect(recoleta.rows.map((l) => l.buyerJid)).toEqual(['a@s.whatsapp.net']);
    const cash = await queryLeads(userId, { q: 'cash', filters: {}, sort: 'recency', cursor: null });
    expect(cash.rows.map((l) => l.buyerJid)).toEqual(['b@s.whatsapp.net']);
    const all = await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: null });
    expect(all.rows).toHaveLength(2);
  });
});

describe('leads buyer-name, search tokens, filters, sort, pagination', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(leads);
    await db.delete(conversations);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(users);
  });

  it('LS-2: queryLeads matches buyerName from the joined conversation', async () => {
    const userId = await seedAgent();
    const convId = await seedConversation(userId, '5491100000041@s.whatsapp.net', 'Priya Patel');
    await upsertLead({ userId, conversationId: convId, buyerJid: '5491100000041@s.whatsapp.net', preferences: { beds: 2 }, state: 'soft' });
    const page = await queryLeads(userId, { q: 'priya', filters: {}, sort: 'recency', cursor: null });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.buyerName).toBe('Priya Patel');
  });

  it('LS-2: queryLeads matches phone digit substring in buyerJid', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: '5491188889999@s.whatsapp.net', preferences: {}, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: '5491177770000@s.whatsapp.net', preferences: {}, state: 'soft' });
    const page = await queryLeads(userId, { q: '8889', filters: {}, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid)).toEqual(['5491188889999@s.whatsapp.net']);
  });

  it('LS-2: queryLeads parses Nbr / N bed bedroom token', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: { beds: 2 }, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'b@s.whatsapp.net', preferences: { beds: 3 }, state: 'soft' });
    expect((await queryLeads(userId, { q: '2br', filters: {}, sort: 'recency', cursor: null })).rows.map((r) => r.buyerJid)).toEqual(['a@s.whatsapp.net']);
    expect((await queryLeads(userId, { q: '3 bed', filters: {}, sort: 'recency', cursor: null })).rows.map((r) => r.buyerJid)).toEqual(['b@s.whatsapp.net']);
  });

  it('LS-2: queryLeads parses budget token $280k (+/-10%)', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: { budgetMaxUsd: 280_000 }, state: 'soft' });
    expect((await queryLeads(userId, { q: '$280k', filters: {}, sort: 'recency', cursor: null })).rows.map((r) => r.buyerJid)).toEqual(['a@s.whatsapp.net']);
    expect((await queryLeads(userId, { q: '$400k', filters: {}, sort: 'recency', cursor: null })).rows).toHaveLength(0);
  });

  it('LS-2: queryLeads handles the PRODUCT.md natural-language lead-bank query', async () => {
    const userId = await seedAgent();
    await upsertLead({
      userId,
      conversationId: null,
      buyerJid: 'match@s.whatsapp.net',
      preferences: { beds: 2, budgetMaxUsd: 280_000, neighborhoods: ['Recoleta'] },
      state: 'qualified',
    });
    await upsertLead({
      userId,
      conversationId: null,
      buyerJid: 'too-expensive@s.whatsapp.net',
      preferences: { beds: 2, budgetMaxUsd: 350_000, neighborhoods: ['Recoleta'] },
      state: 'qualified',
    });
    await upsertLead({
      userId,
      conversationId: null,
      buyerJid: 'wrong-neighborhood@s.whatsapp.net',
      preferences: { beds: 2, budgetMaxUsd: 280_000, neighborhoods: ['Palermo'] },
      state: 'qualified',
    });

    const page = await queryLeads(userId, {
      q: "who's looking for 2br under $300k in Recoleta?",
      filters: {},
      sort: 'recency',
      cursor: null,
    });

    expect(page.rows.map((r) => r.buyerJid)).toEqual(['match@s.whatsapp.net']);
  });

  it('LS-2: queryLeads parses Spanish/Portuguese bed words and native workspace budgets', async () => {
    const userId = await seedAgent();
    await upsertLead({
      userId,
      conversationId: null,
      buyerJid: 'native-match@s.whatsapp.net',
      preferences: {
        beds: 2,
        budgetCurrency: 'ARS',
        budgetNativeMax: 90_000_000,
        neighborhoods: ['Recoleta'],
      },
      state: 'qualified',
    });
    await upsertLead({
      userId,
      conversationId: null,
      buyerJid: 'native-high@s.whatsapp.net',
      preferences: {
        beds: 2,
        budgetCurrency: 'ARS',
        budgetNativeMax: 150_000_000,
        neighborhoods: ['Recoleta'],
      },
      state: 'qualified',
    });
    await upsertLead({
      userId,
      conversationId: null,
      buyerJid: 'native-wrong-beds@s.whatsapp.net',
      preferences: {
        beds: 3,
        budgetCurrency: 'ARS',
        budgetNativeMax: 90_000_000,
        neighborhoods: ['Recoleta'],
      },
      state: 'qualified',
    });

    const spanish = await queryLeads(userId, {
      q: 'quien busca 2 dormitorios hasta 100m en Recoleta',
      filters: {},
      sort: 'recency',
      cursor: null,
      workspaceCurrency: 'ARS',
    });
    const portuguese = await queryLeads(userId, {
      q: 'quem procura 2 quartos abaixo de 100m em Recoleta',
      filters: {},
      sort: 'recency',
      cursor: null,
      workspaceCurrency: 'ARS',
    });

    expect(spanish.rows.map((r) => r.buyerJid)).toEqual(['native-match@s.whatsapp.net']);
    expect(portuguese.rows.map((r) => r.buyerJid)).toEqual(['native-match@s.whatsapp.net']);
  });

  it('LS-3: queryLeads filter by state=qualified returns only qualified leads', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: {}, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'b@s.whatsapp.net', preferences: {}, state: 'qualified' });
    const page = await queryLeads(userId, { q: '', filters: { state: 'qualified' }, sort: 'recency', cursor: null });
    expect(page.rows).toHaveLength(1);
    expect(page.rows[0]?.state).toBe('qualified');
  });

  it('LS-3: queryLeads filter by temperature=hot returns only hot leads', async () => {
    const userId = await seedAgent();
    const hotConv = await seedConversation(userId, 'hot@s.whatsapp.net', null);
    const coldConv = await seedConversation(userId, 'cold@s.whatsapp.net', null);
    const now = Date.now();
    await db.insert(leads).values({ userId, conversationId: hotConv, buyerJid: 'hot@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: new Date(now - 60 * 60 * 1000) });
    await db.insert(leads).values({ userId, conversationId: coldConv, buyerJid: 'cold@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: new Date(now - 30 * 24 * 60 * 60 * 1000) });
    const page = await queryLeads(userId, { q: '', filters: { temperature: 'hot' }, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid)).toEqual(['hot@s.whatsapp.net']);
  });

  it('LS-8: queryLeads temperature filter=cold excludes hot and warm', async () => {
    const userId = await seedAgent();
    const now = Date.now();
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'h@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: new Date(now - 60 * 60 * 1000) });
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'w@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: new Date(now - 7 * 24 * 60 * 60 * 1000) });
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'c@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: null });
    const page = await queryLeads(userId, { q: '', filters: { temperature: 'cold' }, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid)).toEqual(['c@s.whatsapp.net']);
  });

  it('LS-3: queryLeads sort=budget orders highest budgetMaxUsd first', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'lo@s.whatsapp.net', preferences: { budgetMaxUsd: 100_000 }, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'hi@s.whatsapp.net', preferences: { budgetMaxUsd: 500_000 }, state: 'soft' });
    const page = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: null });
    expect(page.rows[0]?.buyerJid).toBe('hi@s.whatsapp.net');
  });

  it('LS-3: a non-numeric budget value does not 500 the budget sort (ranked nulls-last)', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'good@s.whatsapp.net', preferences: { budgetMaxUsd: 200_000 }, state: 'soft' });
    // A corrupt/legacy value that can't cast to numeric — direct insert bypasses
    // the typed upsert path. Without the cast guard the whole list would 500
    // with "invalid input syntax for type numeric".
    await db.insert(leads).values({
      userId,
      conversationId: null,
      buyerJid: 'corrupt@s.whatsapp.net',
      preferences: { budgetMaxUsd: 'corrupt' } as never,
      state: 'soft',
    });
    const page = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: null });
    // Resolves; the good lead ranks first, the corrupt one falls to the null tier.
    expect(page.rows.map((r) => r.buyerJid)).toEqual([
      'good@s.whatsapp.net',
      'corrupt@s.whatsapp.net',
    ]);
  });

  it('LS: a non-numeric beds value does not 500 the beds filter', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'b2@s.whatsapp.net', preferences: { beds: 2 }, state: 'soft' });
    await db.insert(leads).values({
      userId,
      conversationId: null,
      buyerJid: 'bbad@s.whatsapp.net',
      preferences: { beds: 'two' } as never,
      state: 'soft',
    });
    const page = await queryLeads(userId, { q: '', filters: { beds: 2 }, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid)).toEqual(['b2@s.whatsapp.net']);
  });

  it('LS-3: queryLeads sort=budget ranks native-currency budgets when they match the workspace market', async () => {
    // FIX 4: in an AR (ARS) tenant, leads quote ARS budgets in budgetNativeMax.
    // The old budgetExpr only read budgetMaxUsd, so every native lead fell into
    // the NULL tier and never ranked. With the workspace currency supplied, the
    // native budgets must rank by magnitude.
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'lo@s.whatsapp.net', preferences: { budgetCurrency: 'ARS', budgetNativeMax: 90_000_000 }, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'hi@s.whatsapp.net', preferences: { budgetCurrency: 'ARS', budgetNativeMax: 180_000_000 }, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'none@s.whatsapp.net', preferences: {}, state: 'soft' });
    const page = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: null, workspaceCurrency: 'ARS' });
    expect(page.rows.map((r) => r.buyerJid)).toEqual([
      'hi@s.whatsapp.net',
      'lo@s.whatsapp.net',
      'none@s.whatsapp.net',
    ]);
  });

  it('LS-7: budget sort paginates native-currency budgets keyset-consistently', async () => {
    const userId = await seedAgent();
    const total = PAGE_SIZE + 4;
    const base = Date.now();
    for (let i = 0; i < total; i++) {
      await db.insert(leads).values({
        userId,
        conversationId: null,
        buyerJid: `n${i}@s.whatsapp.net`,
        // Descending native budgets so the keyset must walk the non-null tier.
        preferences: { budgetCurrency: 'ARS', budgetNativeMax: 200_000_000 - i * 1_000_000 },
        state: 'soft',
        lastUpdatedAt: new Date(base - i * 1000),
        lastMessageAt: new Date(base - i * 1000),
      });
    }
    const first = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: null, workspaceCurrency: 'ARS' });
    expect(first.rows).toHaveLength(PAGE_SIZE);
    expect(first.nextCursor).not.toBeNull();
    const second = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: first.nextCursor, workspaceCurrency: 'ARS' });
    expect(second.rows).toHaveLength(4);
    expect(second.nextCursor).toBeNull();
    const ids = new Set([...first.rows, ...second.rows].map((r) => r.id));
    expect(ids.size).toBe(total);
  });

  it('LS-8: queryLeads recency sort prefers more recent lastMessageAt over lastUpdatedAt', async () => {
    const userId = await seedAgent();
    const now = Date.now();
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now - 5 * 60 * 1000), lastMessageAt: new Date(now - 60 * 60 * 1000) });
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'b@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: new Date(now - 2 * 24 * 60 * 60 * 1000) });
    const page = await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: null });
    expect(page.rows[0]?.buyerJid).toBe('a@s.whatsapp.net');
  });

  it('LS-4: queryLeads with a q that matches nothing returns an empty page', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: {}, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'b@s.whatsapp.net', preferences: {}, state: 'soft' });
    const page = await queryLeads(userId, { q: 'ZZZNOMATCH', filters: {}, sort: 'recency', cursor: null });
    expect(page.rows).toEqual([]);
    expect(page.nextCursor).toBeNull();
  });

  it('LS-7: queryLeads paginates: first page returns PAGE_SIZE + cursor, second returns the rest', async () => {
    const userId = await seedAgent();
    const total = PAGE_SIZE + 5;
    const base = Date.now();
    for (let i = 0; i < total; i++) {
      await db.insert(leads).values({ userId, conversationId: null, buyerJid: `p${i}@s.whatsapp.net`, preferences: {}, state: 'soft', lastUpdatedAt: new Date(base - i * 1000), lastMessageAt: new Date(base - i * 1000) });
    }
    const first = await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: null });
    expect(first.rows).toHaveLength(PAGE_SIZE);
    expect(first.nextCursor).not.toBeNull();
    const second = await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: first.nextCursor });
    expect(second.rows).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const ids = new Set([...first.rows, ...second.rows].map((r) => r.id));
    expect(ids.size).toBe(total);
  });

  it('LS-7: queryLeads filters stay consistent across cursor pages', async () => {
    const userId = await seedAgent();
    const base = Date.now();
    for (let i = 0; i < PAGE_SIZE + 3; i++) {
      await db.insert(leads).values({ userId, conversationId: null, buyerJid: `q${i}@s.whatsapp.net`, preferences: {}, state: 'qualified', lastUpdatedAt: new Date(base - i * 1000), lastMessageAt: new Date(base - i * 1000) });
    }
    for (let i = 0; i < 5; i++) {
      await db.insert(leads).values({ userId, conversationId: null, buyerJid: `s${i}@s.whatsapp.net`, preferences: {}, state: 'soft', lastUpdatedAt: new Date(base - i * 1000), lastMessageAt: new Date(base - i * 1000) });
    }
    const filters = { state: 'qualified' as const };
    const first = await queryLeads(userId, { q: '', filters, sort: 'recency', cursor: null });
    expect(first.rows).toHaveLength(PAGE_SIZE);
    const second = await queryLeads(userId, { q: '', filters, sort: 'recency', cursor: first.nextCursor });
    expect(second.rows).toHaveLength(3);
    expect([...first.rows, ...second.rows].every((r) => r.state === 'qualified')).toBe(true);
  });

  it('LS-3: hasBudget filter stays scoped to the tenant (no cross-tenant leak)', async () => {
    const tenantA = await seedAgent();
    const tenantB = await seedAgent();
    // Tenant A has no budget at all.
    await upsertLead({ userId: tenantA, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: {}, state: 'soft' });
    // Tenant B has a lead with a native (non-USD) budget. An unparenthesized OR
    // would let this leak into tenant A's hasBudget result.
    await upsertLead({ userId: tenantB, conversationId: null, buyerJid: 'b@s.whatsapp.net', preferences: { budgetCurrency: 'ARS', budgetNativeMax: 9_000_000 }, state: 'soft' });
    const page = await queryLeads(tenantA, { q: '', filters: { hasBudget: true }, sort: 'recency', cursor: null });
    expect(page.rows).toHaveLength(0);
  });

  it('LS-3: hasBudget filter matches native-budget leads within the tenant', async () => {
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'usd@s.whatsapp.net', preferences: { budgetMaxUsd: 300_000 }, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'native@s.whatsapp.net', preferences: { budgetCurrency: 'AED', budgetNativeMax: 1_100_000 }, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'none@s.whatsapp.net', preferences: {}, state: 'soft' });
    const page = await queryLeads(userId, { q: '', filters: { hasBudget: true }, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid).sort()).toEqual(['native@s.whatsapp.net', 'usd@s.whatsapp.net']);
  });

  it('LS-8: temperature=hot excludes leads with a null lastMessageAt (matches the cold pill)', async () => {
    const userId = await seedAgent();
    const now = Date.now();
    // Real hot lead: recent lastMessageAt.
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'real-hot@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: new Date(now - 60 * 60 * 1000) });
    // Web-form / freshly-created lead: null lastMessageAt, fresh lastUpdatedAt.
    // The pill renders 'cold' (leadTemperature null -> cold), so the hot filter
    // must NOT return it.
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'null-msg@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: null });
    const page = await queryLeads(userId, { q: '', filters: { temperature: 'hot' }, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid)).toEqual(['real-hot@s.whatsapp.net']);
  });

  it('LS-8: temperature=warm excludes leads with a null lastMessageAt (matches the cold pill)', async () => {
    const userId = await seedAgent();
    const now = Date.now();
    // Real warm lead: lastMessageAt inside the warm window.
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'real-warm@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: new Date(now - 7 * 24 * 60 * 60 * 1000) });
    // null lastMessageAt with fresh lastUpdatedAt — coalesce would mis-bucket
    // this as warm; the pill says cold.
    await db.insert(leads).values({ userId, conversationId: null, buyerJid: 'null-msg@s.whatsapp.net', preferences: {}, state: 'soft', lastUpdatedAt: new Date(now), lastMessageAt: null });
    const page = await queryLeads(userId, { q: '', filters: { temperature: 'warm' }, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid)).toEqual(['real-warm@s.whatsapp.net']);
  });

  it('LS-7: budget sort paginates through all-null-budget leads without dropping any', async () => {
    const userId = await seedAgent();
    const total = PAGE_SIZE + 5;
    const base = Date.now();
    for (let i = 0; i < total; i++) {
      // All leads have NO budget — null budgetMaxUsd. Under sort=budget these
      // all land in the trailing NULLS LAST tier; the cursor must still walk
      // through them.
      await db.insert(leads).values({ userId, conversationId: null, buyerJid: `nb${i}@s.whatsapp.net`, preferences: {}, state: 'soft', lastUpdatedAt: new Date(base - i * 1000), lastMessageAt: new Date(base - i * 1000) });
    }
    const first = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: null });
    expect(first.rows).toHaveLength(PAGE_SIZE);
    expect(first.nextCursor).not.toBeNull();
    const second = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: first.nextCursor });
    expect(second.rows).toHaveLength(5);
    expect(second.nextCursor).toBeNull();
    const ids = new Set([...first.rows, ...second.rows].map((r) => r.id));
    expect(ids.size).toBe(total);
  });

  it('LS-7: budget sort paginates a mix of non-null and null budgets', async () => {
    const userId = await seedAgent();
    const base = Date.now();
    // First PAGE_SIZE - 2 leads have descending budgets; the remaining have none
    // so the page boundary straddles the non-null -> null tier transition.
    const withBudget = PAGE_SIZE - 2;
    const nullCount = 7;
    for (let i = 0; i < withBudget; i++) {
      await db.insert(leads).values({ userId, conversationId: null, buyerJid: `wb${i}@s.whatsapp.net`, preferences: { budgetMaxUsd: 1_000_000 - i * 10_000 }, state: 'soft', lastUpdatedAt: new Date(base - i * 1000), lastMessageAt: new Date(base - i * 1000) });
    }
    for (let i = 0; i < nullCount; i++) {
      await db.insert(leads).values({ userId, conversationId: null, buyerJid: `nb${i}@s.whatsapp.net`, preferences: {}, state: 'soft', lastUpdatedAt: new Date(base - (withBudget + i) * 1000), lastMessageAt: new Date(base - (withBudget + i) * 1000) });
    }
    const total = withBudget + nullCount;
    const first = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: null });
    expect(first.rows).toHaveLength(PAGE_SIZE);
    const second = await queryLeads(userId, { q: '', filters: {}, sort: 'budget', cursor: first.nextCursor });
    expect(second.rows).toHaveLength(total - PAGE_SIZE);
    expect(second.nextCursor).toBeNull();
    const ids = new Set([...first.rows, ...second.rows].map((r) => r.id));
    expect(ids.size).toBe(total);
  });

  it('LE-7/LS-5: getLead returns buyerName from the joined conversation', async () => {
    const userId = await seedAgent();
    const convId = await seedConversation(userId, 'web:seed_x@web', 'Test Buyer');
    const lead = await upsertLead({ userId, conversationId: convId, buyerJid: 'web:seed_x@web', preferences: {}, state: 'soft' });
    const got = await getLead(userId, lead.id);
    expect(got?.buyerName).toBe('Test Buyer');
  });

  it('queryLeads excludes leads whose source listing is the onboarding sample', async () => {
    // A lead originating from the seeded sample listing must not appear in the
    // CRM (mirrors how the search palette excludes sample listings).
    const userId = await seedAgent();
    const sampleListing = await seedListing(userId, { isSample: true });
    const realListing = await seedListing(userId, { isSample: false });
    const sampleConv = await seedConversation(userId, 'sample@s.whatsapp.net', 'Sample Buyer', sampleListing);
    const realConv = await seedConversation(userId, 'real@s.whatsapp.net', 'Real Buyer', realListing);
    await upsertLead({ userId, conversationId: sampleConv, buyerJid: 'sample@s.whatsapp.net', preferences: {}, state: 'soft' });
    await upsertLead({ userId, conversationId: realConv, buyerJid: 'real@s.whatsapp.net', preferences: {}, state: 'soft' });

    const page = await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid)).toEqual(['real@s.whatsapp.net']);
  });

  it('queryLeads keeps leads with no conversation / no listing visible', async () => {
    // The sample exclusion must NOT drop ordinary leads that have no linked
    // conversation (and therefore no listing to join against).
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'noconv@s.whatsapp.net', preferences: {}, state: 'soft' });
    const convNoListing = await seedConversation(userId, 'nolisting@s.whatsapp.net', 'No Listing', null);
    await upsertLead({ userId, conversationId: convNoListing, buyerJid: 'nolisting@s.whatsapp.net', preferences: {}, state: 'soft' });

    const page = await queryLeads(userId, { q: '', filters: {}, sort: 'recency', cursor: null });
    expect(page.rows.map((r) => r.buyerJid).sort()).toEqual([
      'noconv@s.whatsapp.net',
      'nolisting@s.whatsapp.net',
    ]);
  });

  it('queryLeads treats a % free-text token literally (no LIKE wildcard injection)', async () => {
    // Without escaping, a token of "%" matches every neighborhood/notes value
    // and floods the result with unrelated leads.
    const userId = await seedAgent();
    await upsertLead({ userId, conversationId: null, buyerJid: 'a@s.whatsapp.net', preferences: { neighborhoods: ['Recoleta'] }, state: 'soft' });
    await upsertLead({ userId, conversationId: null, buyerJid: 'b@s.whatsapp.net', preferences: { notes: '50% down payment' }, state: 'soft' });

    // A bare "%" must be a LITERAL percent — matching only the lead whose notes
    // actually contain "%", NOT every row (which an unescaped wildcard would).
    const wildcard = await queryLeads(userId, { q: '%', filters: {}, sort: 'recency', cursor: null });
    expect(wildcard.rows.map((r) => r.buyerJid)).toEqual(['b@s.whatsapp.net']);
    // The literal "50%" still matches the notes containing "50%".
    const literal = await queryLeads(userId, { q: '50%', filters: {}, sort: 'recency', cursor: null });
    expect(literal.rows.map((r) => r.buyerJid)).toEqual(['b@s.whatsapp.net']);
  });

  it('beds filter matches both numeric and legacy string-stored beds', async () => {
    const userId = await seedAgent();
    await db.insert(leads).values([
      {
        userId,
        buyerJid: `54911${rnd()}@s.whatsapp.net`,
        preferences: { beds: 3 },
        state: 'soft',
      },
      {
        userId,
        buyerJid: `54911${rnd()}@s.whatsapp.net`,
        // A hand-edited / legacy import can leave beds as a JSON string.
        preferences: { beds: '3' } as unknown as Record<string, never>,
        state: 'soft',
      },
      {
        userId,
        buyerJid: `54911${rnd()}@s.whatsapp.net`,
        preferences: { beds: 2 },
        state: 'soft',
      },
    ]);

    const page = await queryLeads(userId, {
      q: '',
      filters: { beds: 3 },
      sort: 'recency',
      cursor: null,
    });
    expect(page.rows).toHaveLength(2);
  });

  it('keeps the linked conversation when an import touches an existing lead', async () => {
    const userId = await seedAgent();
    const buyerJid = `54911${rnd()}@s.whatsapp.net`;
    const conversationId = await seedConversation(userId, buyerJid, 'Ana');
    await upsertLead({
      userId,
      conversationId,
      buyerJid,
      preferences: {},
      state: 'soft',
    });
    const imported = await upsertLead({
      userId,
      conversationId: null,
      buyerJid,
      preferences: { source: 'import' },
      state: 'soft',
    });
    expect(imported.conversationId).toBe(conversationId);
  });

  it('finds a buyer by name in any script, by formatted phone and by private note', async () => {
    const userId = await seedAgent();
    const add = async (buyerJid: string, name: string | null, preferences = {}) =>
      upsertLead({
        userId,
        conversationId: name ? await seedConversation(userId, buyerJid, name) : null,
        buyerJid,
        preferences,
        state: 'soft',
      });
    await add('5491122223333@s.whatsapp.net', 'José Núñez');
    await add('web:1', 'محمد', { phone: '+5491144445555' });
    await add('5491166667777@s.whatsapp.net', null, { agentNotes: 'Name: Lucía' });
    const find = async (q: string) =>
      (await queryLeads(userId, { q, filters: {}, sort: 'recency', cursor: null })).rows.map(
        (r) => r.buyerJid,
      );
    expect(await find('jose nunez')).toEqual(['5491122223333@s.whatsapp.net']);
    expect(await find('+54 9 11 2222-3333')).toEqual(['5491122223333@s.whatsapp.net']);
    expect(await find('011 4444-5555')).toEqual(['web:1']);
    expect(await find('(011) 4444-5555')).toEqual(['web:1']);
    expect(await find('محمد')).toEqual(['web:1']);
    expect(await find('lucia')).toEqual(['5491166667777@s.whatsapp.net']);
  });
});
