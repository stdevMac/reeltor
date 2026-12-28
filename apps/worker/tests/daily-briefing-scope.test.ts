import { beforeAll, describe, expect, it, vi } from 'vitest';
import { and, eq, isNotNull } from 'drizzle-orm';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

type DbModule = typeof import('@reeltor/db');
type BriefingModule = typeof import('../src/daily-briefing.js');

let dbm: DbModule;
let makeDefaultBriefingDeps: BriefingModule['makeDefaultBriefingDeps'];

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
  ({ makeDefaultBriefingDeps } = await import('../src/daily-briefing.js'));
});

function unique(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function seedBriefingWorkspace() {
  const [manager, agent, viewer] = await dbm.db
    .insert(dbm.users)
    .values([
      { email: `${unique('brief-manager')}@test.local` },
      { email: `${unique('brief-agent')}@test.local` },
      { email: `${unique('brief-viewer')}@test.local` },
    ])
    .returning();
  if (!manager || !agent || !viewer)
    throw new Error('briefing users seed failed');

  const { org } = await dbm.createOrganization({
    ownerUserId: manager.id,
    name: unique('Briefing Team'),
  });
  await dbm.db.insert(dbm.orgMembers).values([
    { orgId: org.id, userId: agent.id, role: 'agent' },
    { orgId: org.id, userId: viewer.id, role: 'viewer' },
  ]);
  await dbm.db
    .update(dbm.users)
    .set({ activeOrgId: org.id })
    .where(eq(dbm.users.id, agent.id));
  await dbm.db
    .update(dbm.users)
    .set({ activeOrgId: org.id })
    .where(eq(dbm.users.id, viewer.id));

  const [
    personalListing,
    agentPersonalListing,
    managerTeamListing,
    agentTeamListing,
  ] = await dbm.db
    .insert(dbm.listings)
    .values([
      {
        userId: manager.id,
        orgId: null,
        slug: unique('brief-personal'),
        addressFull: 'Personal hidden',
        addressPublicPart: 'Personal hidden',
      },
      {
        userId: agent.id,
        orgId: null,
        slug: unique('brief-agent-personal'),
        addressFull: 'Agent Personal hidden',
        addressPublicPart: 'Agent Personal hidden',
      },
      {
        userId: manager.id,
        orgId: org.id,
        slug: unique('brief-manager-team'),
        addressFull: 'Manager Team',
        addressPublicPart: 'Manager Team',
      },
      {
        userId: agent.id,
        orgId: org.id,
        slug: unique('brief-agent-team'),
        addressFull: 'Agent Team',
        addressPublicPart: 'Agent Team',
      },
    ])
    .returning();
  if (
    !personalListing ||
    !agentPersonalListing ||
    !managerTeamListing ||
    !agentTeamListing
  ) {
    throw new Error('briefing listings seed failed');
  }

  await dbm.db.insert(dbm.viewings).values([
    {
      userId: agent.id,
      orgId: null,
      listingId: agentPersonalListing.id,
      buyerName: 'Agent personal buyer',
      buyerWhatsappE164: '+5491100000004',
      startAt: new Date('2026-06-29T08:00:00Z'),
      endAt: new Date('2026-06-29T09:00:00Z'),
      source: 'public_page',
      status: 'pending',
    },
    {
      userId: manager.id,
      orgId: null,
      listingId: personalListing.id,
      buyerName: 'Personal buyer',
      buyerWhatsappE164: '+5491100000001',
      startAt: new Date('2026-06-29T08:00:00Z'),
      endAt: new Date('2026-06-29T09:00:00Z'),
      source: 'public_page',
      status: 'pending',
    },
    {
      userId: manager.id,
      orgId: org.id,
      listingId: managerTeamListing.id,
      buyerName: 'Manager buyer',
      buyerWhatsappE164: '+5491100000002',
      startAt: new Date('2026-06-29T12:00:00Z'),
      endAt: new Date('2026-06-29T13:00:00Z'),
      source: 'public_page',
      status: 'pending',
    },
    {
      userId: agent.id,
      orgId: org.id,
      listingId: agentTeamListing.id,
      buyerName: 'Agent buyer',
      buyerWhatsappE164: '+5491100000003',
      startAt: new Date('2026-06-29T10:00:00Z'),
      endAt: new Date('2026-06-29T11:00:00Z'),
      source: 'public_page',
      status: 'pending',
    },
  ]);

  const [personalOne, personalTwo, agentPersonal, managerTeam, agentTeam] =
    await dbm.db
      .insert(dbm.conversations)
      .values([
        {
          userId: manager.id,
          orgId: null,
          buyerJid: unique('brief-personal-one'),
        },
        {
          userId: manager.id,
          orgId: null,
          buyerJid: unique('brief-personal-two'),
        },
        {
          userId: agent.id,
          orgId: null,
          buyerJid: unique('brief-agent-personal'),
        },
        {
          userId: manager.id,
          orgId: org.id,
          buyerJid: unique('brief-manager-team'),
        },
        {
          userId: agent.id,
          orgId: org.id,
          buyerJid: unique('brief-agent-team'),
        },
      ])
      .returning();
  if (
    !personalOne ||
    !personalTwo ||
    !agentPersonal ||
    !managerTeam ||
    !agentTeam
  ) {
    throw new Error('briefing conversations seed failed');
  }
  const createdAt = new Date('2026-06-29T07:00:00Z');
  await dbm.db.insert(dbm.messages).values(
    [personalOne, personalTwo, agentPersonal, managerTeam, agentTeam].map(
      (conversation) => ({
        conversationId: conversation.id,
        direction: 'in' as const,
        bodyText: conversation.buyerJid,
        createdAt,
      }),
    ),
  );
  await dbm.db.insert(dbm.leads).values(
    [personalOne, personalTwo, agentPersonal, managerTeam, agentTeam].map(
      (conversation) => ({
        userId: conversation.userId,
        orgId: conversation.orgId,
        conversationId: conversation.id,
        buyerJid: conversation.buyerJid,
        state: 'soft' as const,
        createdAt,
      }),
    ),
  );

  return { manager, agent, viewer };
}

const BRIEFING_WINDOW = {
  dayStart: new Date('2026-06-29T00:00:00Z'),
  dayEnd: new Date('2026-06-30T00:00:00Z'),
  since: new Date('2026-06-29T00:00:00Z'),
};

function dbBriefingDeps() {
  return makeDefaultBriefingDeps({ publish: async () => 1 });
}

describe('default daily briefing workspace scope', () => {
  it('keeps a Team agent assigned-only and excludes their Personal rows', async () => {
    const { agent } = await seedBriefingWorkspace();
    const result = await dbBriefingDeps().getContent(agent.id, BRIEFING_WINDOW);

    expect(result.newLeads).toBe(1);
    expect(result.newMessages).toBe(1);
    expect(result.todayViewings.map((item) => item.listingLabel)).toEqual([
      'Agent Team',
    ]);
  });

  it('gives a Team manager the org aggregate without same-user Personal rows', async () => {
    const { manager } = await seedBriefingWorkspace();
    const result = await dbBriefingDeps().getContent(
      manager.id,
      BRIEFING_WINDOW,
    );

    expect(result.newLeads).toBe(2);
    expect(result.newMessages).toBe(2);
    expect(
      result.todayViewings.map((item) => item.listingLabel).sort(),
    ).toEqual(['Agent Team', 'Manager Team']);
  });

  it('does not count a merged duplicate as a new lead', async () => {
    const { agent } = await seedBriefingWorkspace();
    const [lead] = await dbm.db
      .select()
      .from(dbm.leads)
      .where(and(eq(dbm.leads.userId, agent.id), isNotNull(dbm.leads.orgId)));
    await dbm.db.insert(dbm.leads).values({
      userId: agent.id,
      orgId: lead!.orgId,
      buyerJid: 'merged-duplicate@s.whatsapp.net',
      mergedIntoLeadId: lead!.id,
      createdAt: lead!.createdAt,
    });
    const result = await dbBriefingDeps().getContent(agent.id, BRIEFING_WINDOW);
    expect(result.newLeads).toBe(1);
  });

  it('hides teammates’ buyers from a manager when only the assigned agent may see them', async () => {
    const { manager } = await seedBriefingWorkspace();
    await dbm.db
      .update(dbm.organizations)
      .set({ leadVisibility: 'assigned', clientVisibility: 'assigned' })
      .where(eq(dbm.organizations.ownerUserId, manager.id));
    const result = await dbBriefingDeps().getContent(manager.id, BRIEFING_WINDOW);
    expect(result.newLeads).toBe(1);
    expect(result.newMessages).toBe(1);
    expect(result.todayViewings.map((item) => item.buyerName)).toEqual(['Manager buyer']);
  });

  it('gives a Team viewer the same read-only org aggregate', async () => {
    const { viewer } = await seedBriefingWorkspace();
    const result = await dbBriefingDeps().getContent(
      viewer.id,
      BRIEFING_WINDOW,
    );

    expect(result.newLeads).toBe(2);
    expect(result.newMessages).toBe(2);
    expect(
      result.todayViewings.map((item) => item.listingLabel).sort(),
    ).toEqual(['Agent Team', 'Manager Team']);
  });
});
