import { NotSentError } from '@reeltor/messaging';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { resolveViewingCompositeTestDatabaseUrl } from './viewing-composite-test-database-url.js';

// Hard fence before any DB client import or mutation.
process.env.DATABASE_URL = resolveViewingCompositeTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let outcome: typeof import('../src/viewing-outcome-sweep.js');
let firstTouch: typeof import('../src/messaging/first-touch-billing');
let leadMod: typeof import('../src/messaging/lead-extractor');
let recorderMod: typeof import('../src/messaging/message-recorder');
let prefsMod: typeof import('../src/messaging/lead-prefs-drizzle');
let senders: typeof import('../src/messaging/viewing-buyer-sender');
let lookupMod: typeof import('../src/messaging/conversation-lookup-drizzle');
let alerts: typeof import('../src/messaging/agent-alerts');
let anchor: typeof import('../src/messaging/listing-anchor');

const userIds: string[] = [];

beforeAll(async () => {
  const globals = globalThis as {
    __reeltorDb__?: unknown;
    __reeltorPgClient__?: { end?: () => Promise<void> };
  };
  await globals.__reeltorPgClient__?.end?.().catch(() => {});
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  outcome = await import('../src/viewing-outcome-sweep.js');
  firstTouch = await import('../src/messaging/first-touch-billing');
  leadMod = await import('../src/messaging/lead-extractor');
  recorderMod = await import('../src/messaging/message-recorder');
  prefsMod = await import('../src/messaging/lead-prefs-drizzle');
  senders = await import('../src/messaging/viewing-buyer-sender');
  lookupMod = await import('../src/messaging/conversation-lookup-drizzle');
  alerts = await import('../src/messaging/agent-alerts');
  anchor = await import('../src/messaging/listing-anchor');
}, 30_000);

afterEach(async () => {
  for (const id of userIds.splice(0)) {
    await dbm.db.delete(dbm.users).where(eq(dbm.users.id, id));
  }
});

async function seedUser(): Promise<string> {
  const id = crypto.randomUUID();
  await dbm.db.insert(dbm.users).values({ id, email: `${id}@test.local` });
  userIds.push(id);
  return id;
}

async function seedConversation(userId: string, buyerJid: string) {
  const [row] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId, buyerJid, mode: 'auto', lastMessageAt: new Date() })
    .returning();
  return row!;
}

describe('claimDueViewings against real Postgres', () => {
  it('claims an ended viewing once and returns a real Date', async () => {
    const userId = await seedUser();
    const startAt = new Date('2026-06-01T17:00:00Z');
    const [viewing] = await dbm.db
      .insert(dbm.viewings)
      .values({
        userId,
        buyerJid: '5491122223333@s.whatsapp.net',
        startAt,
        endAt: new Date('2026-06-01T17:30:00Z'),
        status: 'confirmed',
        source: 'whatsapp_ai',
      } as never)
      .returning();
    const claim = () =>
      dbm.db.transaction((tx) =>
        outcome.claimDueViewings(tx as never, new Date('2026-06-02T00:00:00Z')),
      );
    const mine = (await claim()).filter((v) => v.id === viewing!.id);
    expect(mine).toHaveLength(1);
    expect(mine[0]!.startAt).toEqual(startAt);
    expect((await claim()).filter((v) => v.id === viewing!.id)).toEqual([]);
  });
});

describe('the list a buyer picks a listing from', () => {
  it('names each one only by what the agent shows', async () => {
    const userId = await seedUser();
    const base = {
      userId,
      status: 'active' as const,
      addressFull: 'Arce 950',
      addressPublicPart: 'Arce al 900',
      neighborhood: 'Palermo',
      propertyType: 'apartment' as const,
    };
    await dbm.db.insert(dbm.listings).values([
      { ...base, slug: 'arce-950', createdAt: new Date(1000) },
      {
        ...base,
        slug: 'arce-950-2',
        createdAt: new Date(2000),
        fieldVisibility: { neighborhood: 'private', addressPublicPart: 'private' },
      },
    ]);
    const roster = await anchor.listAgentActiveListings(userId);
    expect(roster.map((r) => anchor.rosterLabel(r, 'es'))).toEqual([
      'Palermo',
      'Departamento',
    ]);
  });
});

describe('first-touch greeting', () => {
  it('is not reserved again once the greeting was recorded', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122224444@s.whatsapp.net';
    const conv = await seedConversation(userId, buyerJid);
    const args = {
      operationKey: `first-touch:${conv.id}`,
      runnerUserId: userId,
      conversationId: conv.id,
      buyerJid,
    };
    expect(await firstTouch.reserveFirstTouchCredit(args)).not.toBeNull();
    await dbm.db.insert(dbm.messages).values({
      conversationId: conv.id,
      direction: 'out',
      bodyText: 'hola',
      waMessageId: args.operationKey,
    });
    expect(await firstTouch.reserveFirstTouchCredit(args)).toBeNull();
  });

  it('is not sent once the buyer said STOP on another number of theirs', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122224445@s.whatsapp.net';
    const conv = await seedConversation(userId, buyerJid);
    const other = await seedConversation(userId, '5491122224446@s.whatsapp.net');
    const [lead] = await dbm.db.insert(dbm.leads).values({ userId, buyerJid }).returning();
    await dbm.db
      .insert(dbm.leads)
      .values({ userId, buyerJid: other.buyerJid, mergedIntoLeadId: lead!.id });
    const reserve = () =>
      firstTouch.reserveFirstTouchCredit({
        operationKey: `first-touch:${conv.id}`,
        runnerUserId: userId,
        conversationId: conv.id,
        buyerJid,
      });
    expect(await reserve()).not.toBeNull();
    await dbm.db
      .update(dbm.conversations)
      .set({ mode: 'opted_out' })
      .where(eq(dbm.conversations.id, other.id));
    expect(await reserve()).toBeNull();
  });
});

describe('lead extraction', () => {
  it('captures a soft lead with no model configured', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122225555@s.whatsapp.net';
    const conv = await seedConversation(userId, buyerJid);
    await dbm.db.insert(dbm.messages).values({
      conversationId: conv.id,
      direction: 'in',
      bodyText: 'Hola, ¿sigue disponible?',
    });
    const out = await new leadMod.LeadExtractor({ userId, llm: null }).extract(
      buyerJid,
    );
    expect(out).toMatchObject({ nextState: 'soft', extracted: false });
    expect(out!.lead.buyerJid).toBe(buyerJid);
  });

  it.each([
    ['soft', ['beds', 'state'], 3],
    ['qualified', undefined, 2],
  ] as const)('a lead the agent set back is not qualified again (%s)', async (state, agentSetFields, beds) => {
    const userId = await seedUser();
    const buyerJid = `54911222255${beds}9@s.whatsapp.net`;
    const conv = await seedConversation(userId, buyerJid);
    await dbm.db.insert(dbm.messages).values(
      ['Hola', 'Busco 2 ambientes en Palermo'].map((bodyText) => ({
        conversationId: conv.id,
        direction: 'in' as const,
        bodyText,
      })),
    );
    await dbm.db.insert(dbm.leads).values({
      userId,
      buyerJid,
      state: 'soft',
      preferences: { beds: 3, ...(agentSetFields && { agentSetFields: [...agentSetFields] }) },
    });
    const read = {
      budgetMinUsd: null, budgetMaxUsd: 200000, budgetCurrency: 'USD', budgetNativeMin: null, budgetNativeMax: null,
      beds: 2, baths: null, neighborhoods: ['Palermo'], timeline: '30 days', financing: 'cash', languages: [], notes: null,
      incomeCoverageClaimed: null, guaranteesAvailable: [], occupants: null, qualificationNotes: null, qualificationReason: null,
    };
    const out = await new leadMod.LeadExtractor({
      userId,
      llm: { complete: async () => ({ text: JSON.stringify(read), model: 'fake' }) } as never,
    }).extract(buyerJid);
    expect(out!.lead).toMatchObject({ state, preferences: { beds, budgetMaxUsd: 200000 } });
  });

  it.each(['auto', 'taken_over'] as const)('any message wakes a sleeping lead (%s)', async (mode) => {
    const userId = await seedUser();
    const buyerJid = `54911${mode === 'auto' ? '22225557' : '22225558'}@s.whatsapp.net`;
    const conv = await seedConversation(userId, buyerJid);
    await dbm.db.update(dbm.conversations).set({ mode }).where(eq(dbm.conversations.id, conv.id));
    const old = new Date(Date.now() - 80 * 3600_000);
    const [lead] = await dbm.db
      .insert(dbm.leads)
      .values({ userId, buyerJid, state: 'soft', preferences: {}, lastMessageAt: old, dormantAt: old })
      .returning();
    const recorder = new recorderMod.DrizzleMessageRecorder(userId);
    const now = async () =>
      (await dbm.db.select().from(dbm.leads).where(eq(dbm.leads.id, lead!.id)))[0]!;
    await recorder.recordInbound(buyerJid, 'sigue disponible?', 'wamid-1');
    expect((await now()).dormantAt).toBeNull();
    expect((await now()).lastMessageAt!.getTime()).toBeGreaterThan(old.getTime());
    // The same message delivered twice is not new activity.
    await dbm.db.update(dbm.leads).set({ dormantAt: old }).where(eq(dbm.leads.id, lead!.id));
    await recorder.recordInbound(buyerJid, 'sigue disponible?', 'wamid-1');
    expect((await now()).dormantAt).not.toBeNull();
  });

  it('reads the newest messages of a long thread', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122226666@s.whatsapp.net';
    const conv = await seedConversation(userId, buyerJid);
    const base = Date.parse('2026-06-01T00:00:00Z');
    await dbm.db.insert(dbm.messages).values(
      Array.from({ length: 70 }, (_, i) => ({
        conversationId: conv.id,
        direction: 'in' as const,
        bodyText: `msg-${i}-end`,
        createdAt: new Date(base + i * 1000),
      })),
    );
    let prompt = '';
    await new leadMod.LeadExtractor({
      userId,
      llm: {
        complete: async (args: unknown) => {
          prompt = JSON.stringify(args);
          return { text: '{}', model: 'fake' };
        },
      } as never,
    })
      .extract(buyerJid)
      .catch(() => null);
    expect(prompt).toContain('msg-69-end');
    expect(prompt).not.toContain('msg-0-end');
    expect(prompt.indexOf('msg-68-end')).toBeLessThan(prompt.indexOf('msg-69-end'));
  });
});

describe('voice notes and photos', () => {
  const turns = [
    {
      bodyText: '[audio message]',
      aiMeta: { transcript: 'busco tres ambientes en Palermo' },
    },
    {
      bodyText: '[image]',
      aiMeta: { mediaDescription: 'un balcón con parrilla' },
    },
    {
      bodyText: 'algo así',
      aiMeta: { mediaDescription: 'una cocina blanca' },
    },
    { bodyText: '[video]', aiMeta: null },
  ];
  const asRead = [
    'busco tres ambientes en Palermo',
    '[attachment: un balcón con parrilla]',
    'algo así\n[attachment: una cocina blanca]',
    '[video]',
  ];

  async function seedTurns(userId: string, buyerJid: string, listingId?: string) {
    const [conv] = await dbm.db
      .insert(dbm.conversations)
      .values({ userId, buyerJid, listingId, mode: 'auto', lastMessageAt: new Date() })
      .returning();
    await dbm.db.insert(dbm.messages).values(
      turns.map((turn, i) => ({
        conversationId: conv!.id,
        direction: 'in' as const,
        createdAt: new Date(Date.parse('2026-06-01T00:00:00Z') + i * 1000),
        ...turn,
      })),
    );
  }

  it('reach the assistant’s history as text', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122227771@s.whatsapp.net';
    await dbm.db
      .insert(dbm.agentProfile)
      .values({ userId, slug: `media-${userId}`, displayName: 'Caro' });
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId,
        slug: `media-${userId}`,
        status: 'active',
        addressFull: 'Honduras 4500',
      } as never)
      .returning();
    await seedTurns(userId, buyerJid, listing!.id);
    const ctx = await lookupMod.createDrizzleConversationLookup(userId)(buyerJid);
    expect(ctx!.history).toEqual(asRead.map((text) => ({ who: 'buyer', text })));
  });

  it("come with the agent's market when the listing has none", async () => {
    const userId = await seedUser();
    const buyerJid = '5491122227773@s.whatsapp.net';
    await dbm.db
      .insert(dbm.agentProfile)
      .values({ userId, slug: `market-${userId}`, displayName: 'Caro', market: 'AR' });
    const [listing] = await dbm.db
      .insert(dbm.listings)
      .values({
        userId,
        slug: `market-${userId}`,
        status: 'active',
        addressFull: 'Honduras 4500',
      } as never)
      .returning();
    await seedTurns(userId, buyerJid, listing!.id);
    const ctx = await lookupMod.createDrizzleConversationLookup(userId)(buyerJid);
    expect(ctx!.listing.market).toBe('AR');
  });

  it('reach the lead extractor', async () => {
    const userId = await seedUser();
    const buyerJid = '5491122227772@s.whatsapp.net';
    await seedTurns(userId, buyerJid);
    let prompt = '';
    await new leadMod.LeadExtractor({
      userId,
      llm: {
        complete: async ({ user }: { user: string }) => {
          prompt = user;
          return { text: '{}', model: 'fake' };
        },
      } as never,
    })
      .extract(buyerJid)
      .catch(() => null);
    expect(prompt).toBe(
      `TRANSCRIPT:\n${asRead.map((text) => `BUYER: ${text}`).join('\n')}`,
    );
  });
});

/** A merged lead keeps its address, so what arrives there belongs to the survivor. */
describe('a buyer whose lead was merged', () => {
  const phoneJid = '5491122227777@s.whatsapp.net';

  /** `address` was merged into a lead with the values in `survivor`. */
  async function seedMerged(
    userId: string,
    address: Partial<typeof dbm.leads.$inferInsert>,
    survivor: Partial<typeof dbm.leads.$inferInsert> = {},
  ) {
    const [open] = await dbm.db
      .insert(dbm.leads)
      .values({ userId, buyerJid: 'web:kept', preferences: { beds: 3 }, ...survivor })
      .returning();
    const [merged] = await dbm.db
      .insert(dbm.leads)
      .values({
        userId,
        buyerJid: phoneJid,
        mergedIntoLeadId: open!.id,
        mergedAt: new Date(),
        ...address,
      })
      .returning();
    return { survivorId: open!.id, mergedId: merged!.id };
  }
  const leadRows = (userId: string) =>
    dbm.db.select().from(dbm.leads).where(eq(dbm.leads.userId, userId));

  it('has new messages, preferences and notes read from the surviving lead', async () => {
    const userId = await seedUser();
    const { survivorId, mergedId } = await seedMerged(userId, {});
    await new recorderMod.DrizzleMessageRecorder(userId).recordInbound(
      phoneJid,
      'Hola',
      'wa-merged-1',
    );
    const extractor = new leadMod.LeadExtractor({ userId, llm: null });
    expect((await extractor.extract(phoneJid))?.lead.id).toBe(survivorId);
    // The second message is not extracted, only looked up.
    expect((await extractor.extract(phoneJid))?.lead.id).toBe(survivorId);
    expect(await prefsMod.createDrizzleLeadPrefs(userId)(phoneJid)).toEqual({ beds: 3 });

    const rows = await leadRows(userId);
    expect(rows).toHaveLength(2);
    expect(rows.find((l) => l.id === survivorId)?.conversationId).not.toBeNull();
    expect(rows.find((l) => l.id === mergedId)?.lastMessageAt).toBeNull();
  });

  it('does not move the thread of a lead that now belongs to a teammate', async () => {
    const userId = await seedUser();
    const teammateId = await seedUser();
    const orgId = crypto.randomUUID();
    await dbm.db
      .insert(dbm.organizations)
      .values({ id: orgId, ownerUserId: teammateId, name: 'Merge team', slug: `t-${orgId}` });
    await dbm.db
      .insert(dbm.orgMembers)
      .values([
        { orgId, userId, role: 'agent', status: 'active' },
        { orgId, userId: teammateId, role: 'manager', status: 'active' },
      ]);
    await dbm.db.update(dbm.users).set({ activeOrgId: orgId }).where(eq(dbm.users.id, userId));
    const own = { userId: teammateId, orgId, buyerJid: 'web:teammate' };
    const [kept] = await dbm.db
      .insert(dbm.conversations)
      .values({ ...own, mode: 'auto' })
      .returning();
    const { survivorId } = await seedMerged(userId, { orgId }, { ...own, conversationId: kept!.id });
    try {
      await new recorderMod.DrizzleMessageRecorder(userId).recordInbound(phoneJid, 'Hola', 'wa-3');
      const out = await new leadMod.LeadExtractor({ userId, llm: null }).extract(phoneJid);
      expect(out?.lead).toMatchObject({ id: survivorId, conversationId: kept!.id });
      expect(out?.lead.lastMessageAt).not.toBeNull();
    } finally {
      await dbm.db.delete(dbm.leads).where(eq(dbm.leads.orgId, orgId));
      await dbm.db.delete(dbm.conversations).where(eq(dbm.conversations.orgId, orgId));
      await dbm.db.update(dbm.users).set({ activeOrgId: null }).where(eq(dbm.users.id, userId));
      await dbm.db.delete(dbm.orgMembers).where(eq(dbm.orgMembers.orgId, orgId));
      await dbm.db.delete(dbm.organizations).where(eq(dbm.organizations.id, orgId));
    }
  });

  it('stays merged when WhatsApp reveals the phone behind a BSUID', async () => {
    const userId = await seedUser();
    const bsuid = `US.${crypto.randomUUID()}`;
    const [conv] = await dbm.db
      .insert(dbm.conversations)
      .values({ userId, buyerJid: `${bsuid}@bsuid.kapso`, buyerBsuid: bsuid, mode: 'auto' })
      .returning();
    const { survivorId } = await seedMerged(userId, {});
    await dbm.db.insert(dbm.leads).values({
      userId,
      buyerJid: `${bsuid}@bsuid.kapso`,
      buyerBsuid: bsuid,
      conversationId: conv!.id,
    });
    await new recorderMod.DrizzleMessageRecorder(userId).recordInbound(
      phoneJid,
      'Hola',
      'wa-merged-2',
      { businessScopedUserId: bsuid },
    );
    const open = (await leadRows(userId)).filter((l) => !l.mergedIntoLeadId);
    expect(open).toHaveLength(1);
    expect(open[0]).toMatchObject({ id: survivorId, conversationId: conv!.id });
  });

  it('keeps a teammate’s lead apart when WhatsApp reveals the phone', async () => {
    const userId = await seedUser();
    const teammateId = await seedUser();
    const orgId = crypto.randomUUID();
    const bsuid = `US.${crypto.randomUUID()}`;
    await dbm.db
      .insert(dbm.organizations)
      .values({ id: orgId, ownerUserId: teammateId, name: 'Apart team', slug: `t-${orgId}` });
    await dbm.db.insert(dbm.orgMembers).values([
      { orgId, userId, role: 'agent', status: 'active' },
      { orgId, userId: teammateId, role: 'manager', status: 'active' },
    ]);
    await dbm.db.update(dbm.users).set({ activeOrgId: orgId }).where(eq(dbm.users.id, userId));
    const [conv] = await dbm.db
      .insert(dbm.conversations)
      .values({ userId, orgId, buyerJid: `${bsuid}@bsuid.kapso`, buyerBsuid: bsuid, mode: 'auto' })
      .returning();
    // Our row on the phone was merged into the teammate's lead.
    const { survivorId } = await seedMerged(
      userId,
      { orgId },
      { userId: teammateId, orgId, buyerJid: 'web:teammate' },
    );
    const [own] = await dbm.db
      .insert(dbm.leads)
      .values({
        userId,
        orgId,
        buyerJid: `${bsuid}@bsuid.kapso`,
        buyerBsuid: bsuid,
        conversationId: conv!.id,
      })
      .returning();
    try {
      await new recorderMod.DrizzleMessageRecorder(userId).recordInbound(
        phoneJid,
        'Hola',
        'wa-apart-1',
        { businessScopedUserId: bsuid },
      );
      const rows = await dbm.db.select().from(dbm.leads).where(eq(dbm.leads.orgId, orgId));
      const open = rows.filter((l) => !l.mergedIntoLeadId).map((l) => l.id);
      expect(open.sort()).toEqual([survivorId, own!.id].sort());
      expect(rows.find((l) => l.id === survivorId)?.conversationId).toBeNull();
    } finally {
      await dbm.db.delete(dbm.leads).where(eq(dbm.leads.orgId, orgId));
      await dbm.db.delete(dbm.conversations).where(eq(dbm.conversations.orgId, orgId));
      await dbm.db.update(dbm.users).set({ activeOrgId: null }).where(eq(dbm.users.id, userId));
      await dbm.db.delete(dbm.orgMembers).where(eq(dbm.orgMembers.orgId, orgId));
      await dbm.db.delete(dbm.organizations).where(eq(dbm.organizations.id, orgId));
    }
  });

  it('gets the viewing decision on the number of the surviving lead', async () => {
    const userId = await seedUser();
    const conv = await seedConversation(userId, 'web:form');
    await seedMerged(
      userId,
      { buyerJid: 'web:form', conversationId: conv.id },
      { buyerJid: phoneJid },
    );
    const sent: string[] = [];
    const s = senders.createViewingSenders({
      assignedUserId: userId,
      sendToJid: async () => {},
      sendBuyerText: async (jid) => {
        sent.push(jid);
        return { providerMessageId: 'wa:1' };
      },
    });
    await s.sendBuyer({
      deliveryKey: `viewing-decision_${crypto.randomUUID()}`,
      viewingId: crypto.randomUUID(),
      conversationId: conv.id,
      buyerJid: 'web:form',
      text: 'Confirmada',
    } as never);
    expect(sent).toEqual([phoneJid]);
  });
});

describe('Telegram buyers', () => {
  it('get a conversation on the telegram channel', async () => {
    const userId = await seedUser();
    const recorder = new recorderMod.DrizzleMessageRecorder(userId);
    await recorder.recordInbound('tg:777', 'hola', 'tg:777:1');
    const [conv] = await dbm.db
      .select({ channel: dbm.conversations.channel })
      .from(dbm.conversations)
      .where(eq(dbm.conversations.userId, userId));
    expect(conv?.channel).toBe('telegram');
  });

  it('receive the viewing decision', async () => {
    const userId = await seedUser();
    const conv = await seedConversation(userId, 'tg:778');
    const sent: string[] = [];
    const s = senders.createViewingSenders({
      assignedUserId: userId,
      sendToJid: async () => {},
      sendBuyerText: async (jid) => {
        sent.push(jid);
        return { providerMessageId: 'tg:778:5' };
      },
    });
    await s.sendBuyer({
      deliveryKey: `viewing-decision_${crypto.randomUUID()}`,
      conversationId: conv.id,
      viewingId: crypto.randomUUID(),
      buyerJid: 'tg:778',
      text: 'Confirmada',
    } as never);
    expect(sent).toEqual(['tg:778']);
  });
});

it('says so when a buyer who asked us to stop is not told', async () => {
  const userId = await seedUser();
  const [conv] = await dbm.db
    .insert(dbm.conversations)
    .values({ userId, buyerJid: 'tg:779', channel: 'telegram', mode: 'opted_out' })
    .returning();
  const sendBuyerText = vi.fn();
  const s = senders.createViewingSenders({ assignedUserId: userId, sendToJid: async () => {}, sendBuyerText });
  expect(
    await s.sendBuyer({
      deliveryKey: `viewing-decision_${crypto.randomUUID()}`,
      conversationId: conv!.id,
      viewingId: crypto.randomUUID(),
      buyerJid: 'tg:779',
      text: 'Confirmada',
    } as never),
  ).toBe('refused');
  expect(sendBuyerText).not.toHaveBeenCalled();
});

describe('agent notifications', () => {
  it.each(['agent_new_request', 'agent_reminder', 'agent_outcome_prompt'])(
    'delivers %s exactly once',
    async (kind) => {
      const userId = await seedUser();
      const viewingId = crypto.randomUUID();
      const deliveryKey = `${kind}_${viewingId}`;
      await dbm.db.insert(dbm.jobOutbox).values({
        topic: 'viewing-notification',
        dedupeKey: deliveryKey,
        status: 'pending',
        availableAt: new Date(),
        payload: { notification: { kind, userId, viewingId } },
      });
      const sendToJid = vi.fn(async () => {});
      const s = senders.createViewingSenders({
        assignedUserId: userId,
        sendToJid,
        sendBuyerText: async () => {},
      });
      const args = { deliveryKey, viewingId, jid: '5491100@s.whatsapp.net', text: 'x' };
      try {
        await s.sendAgent!(args as never);
        await s.sendAgent!(args as never);
        expect(sendToJid).toHaveBeenCalledTimes(1);
      } finally {
        await dbm.db
          .delete(dbm.jobOutbox)
          .where(eq(dbm.jobOutbox.dedupeKey, deliveryKey));
      }
    },
  );

  async function sendReminder(
    sendToJid: () => Promise<string | null>,
    emailAgent?: (text: string) => Promise<void>,
    extra: object = {},
  ) {
    const userId = await seedUser();
    const viewingId = crypto.randomUUID();
    const deliveryKey = `agent_reminder_${viewingId}`;
    await dbm.db.insert(dbm.jobOutbox).values({
      topic: 'viewing-notification',
      dedupeKey: deliveryKey,
      status: 'pending',
      availableAt: new Date(),
      payload: { notification: { kind: 'agent_reminder', userId, viewingId }, ...extra },
    });
    const s = senders.createViewingSenders({
      assignedUserId: userId,
      sendToJid,
      emailAgent,
      sendBuyerText: async () => {},
    });
    await s.sendAgent!({
      deliveryKey,
      viewingId,
      jid: '5491100@s.whatsapp.net',
      text: 'recordatorio',
      emailKind: 'reminder',
    }).catch(() => {});
    const [row] = await dbm.db
      .delete(dbm.jobOutbox)
      .where(eq(dbm.jobOutbox.dedupeKey, deliveryKey))
      .returning();
    return (row!.payload as { agentDelivery: Record<string, unknown> }).agentDelivery;
  }

  it('keeps what a later delivery failure needs', async () => {
    expect(await sendReminder(async () => 'wamid.rem')).toMatchObject({
      state: 'accepted',
      providerMessageId: 'wamid.rem',
      text: 'recordatorio',
    });
  });

  it('settles a message that surely did not go out as failed, not unknown', async () => {
    expect(
      await sendReminder(async () => {
        throw new NotSentError('connection refused');
      }),
    ).toMatchObject({ state: 'failed', errorCode: 'not_sent' });
  });

  it('emails what WhatsApp refuses outside the 24 h window', async () => {
    const refused = async () => {
      throw Object.assign(new Error('131047'), { code: 131047 });
    };
    const emailAgent = vi.fn(async () => {});
    expect(await sendReminder(refused, emailAgent)).toMatchObject({ state: 'accepted' });
    expect(emailAgent).toHaveBeenCalledExactlyOnceWith(expect.any(String), 'reminder');
    await sendReminder(refused, emailAgent, { email: { to: 'x' } });
    expect(emailAgent).toHaveBeenCalledTimes(1);
  });

  it('ties a delivered alert to its buyer thread, once', async () => {
    const userId = await seedUser();
    const conv = await seedConversation(userId, '5491122228888@s.whatsapp.net');
    await dbm.db.insert(dbm.messages).values({
      conversationId: conv.id,
      direction: 'escalation_out',
      bodyText: 'aviso',
      aiMeta: { alertId: 'a1' },
    });
    const alert = { userId, summary: 'aviso', conversationId: conv.id };
    await alerts.recordAlertDelivered({ ...alert, alertId: 'a1' }, 'wamid.deferred');
    await alerts.recordAlertDelivered(alert, 'wamid.reping');
    const other = await seedUser();
    await alerts.recordAlertDelivered({ ...alert, userId: other }, 'wamid.stranger');
    const rows = await dbm.db
      .select()
      .from(dbm.messages)
      .where(eq(dbm.messages.conversationId, conv.id));
    expect(rows.map((r) => r.aiMeta?.providerMessageId).sort()).toEqual([
      'wamid.deferred',
      'wamid.reping',
    ]);
  });
});

describe('what a buyer adds while the agent has the question', () => {
  it('is answered after a restart, once, knowing what the agent said', async () => {
    const { AGENT, ANA, setup } = await import('./helpers/engine-harness');
    const { DrizzleConversationStorage } = await import(
      '../src/messaging/storage-drizzle'
    );
    const userId = await seedUser();
    await dbm.db.insert(dbm.agentProfile).values({ userId, slug: `carlos-${userId}`, displayName: 'Carlos' });
    await dbm.db.insert(dbm.listings).values({
      userId,
      slug: 'arce-950',
      status: 'active',
      addressFull: 'Arce 950',
    });
    const start = (escalates: boolean) =>
      setup({
        storage: new DrizzleConversationStorage(userId),
        messages: new recorderMod.DrizzleMessageRecorder(userId),
        decide: ({ text }) =>
          escalates
            ? { kind: 'escalate' }
            : { kind: 'answer', text: `respuesta a ${text}` },
      });
    const id = (n: number) => ({ providerMessageId: `wamid.${userId}.${n}` });

    const before = await start(true);
    await before.say(ANA, '¿aceptan mascotas?', id(1));
    await before.say(ANA, '¿tiene balcón?', id(2));
    await before.engine.drain();
    expect(before.sentTo(AGENT).at(-1)).toContain('¿tiene balcón?');
    // The process dies before this one reaches the agent.
    await new recorderMod.DrizzleMessageRecorder(userId).recordInbound(
      ANA,
      '¿tiene cochera?',
      `wamid.${userId}.3`,
    );

    const after = await start(false);
    await after.say(AGENT, 'Sí, sin problema');
    expect(after.sentTo(ANA)).toEqual([
      'Sí, sin problema',
      'respuesta a ¿tiene cochera?',
    ]);
    const recorder = new recorderMod.DrizzleMessageRecorder(userId);
    expect((await recorder.openThread(ANA)).open).toEqual([]);

    const ctx = await lookupMod.createDrizzleConversationLookup(userId)(ANA);
    expect(ctx!.history).toContainEqual({ who: 'agent', text: 'Sí, sin problema' });
  });
});

describe('a chat given back to the AI in the inbox while no worker runs', () => {
  async function handedBack() {
    const { ANA } = await import('./helpers/engine-harness');
    const userId = await seedUser();
    await dbm.db
      .insert(dbm.agentProfile)
      .values({ userId, slug: `carla-${userId}`, displayName: 'Carla' });
    const conversation = await seedConversation(userId, ANA);
    await dbm.db.insert(dbm.messages).values({
      conversationId: conversation.id,
      direction: 'in',
      bodyText: '¿tiene cochera?',
      waMessageId: `wamid.${userId}`,
    });
    const payload = {
      userId,
      orgId: null,
      command: { kind: 'resume' as const, buyerJid: ANA, conversationId: conversation.id },
    };
    return { ANA, userId, conversation, payload };
  }

  it('is answered once the worker is back', async () => {
    const { setup } = await import('./helpers/engine-harness');
    const { DrizzleConversationStorage } = await import(
      '../src/messaging/storage-drizzle'
    );
    const { createThreadResumeHandler } = await import(
      '../src/messaging/thread-resume'
    );
    const { ANA, userId, payload } = await handedBack();
    const messages = new recorderMod.DrizzleMessageRecorder(userId);
    const t = await setup({
      storage: new DrizzleConversationStorage(userId),
      messages,
      decide: ({ text }) => ({ kind: 'answer', text: `respuesta a ${text}` }),
    });
    const resume = createThreadResumeHandler({
      getEngine: () => t.engine,
      getTransport: () => t.transport,
      messages,
      hasServiceAccess: async () => true,
    });
    await resume(payload);
    await resume(payload);
    expect(t.sentTo(ANA)).toEqual(['respuesta a ¿tiene cochera?']);
  });

  it('is reported to the agent when WhatsApp never came back', async () => {
    const { reportUnansweredResume } = await import('../src/messaging/runtime');
    const { conversation, payload } = await handedBack();
    const email = vi.fn(async (_userId: string, _text: string) => {});
    await reportUnansweredResume(payload, email);
    expect(email).toHaveBeenCalledTimes(1);
    expect(email.mock.calls[0]![1]).toContain('+5491122223333');

    await dbm.db.insert(dbm.messages).values({
      conversationId: conversation.id,
      direction: 'out',
      bodyText: 'Sí, una',
      aiMeta: { source: 'manual_agent' },
      createdAt: new Date(Date.now() + 1000),
    });
    await reportUnansweredResume(payload, email);
    expect(email).toHaveBeenCalledTimes(1);
  });
});
