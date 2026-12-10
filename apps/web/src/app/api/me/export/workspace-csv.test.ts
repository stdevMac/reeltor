import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  conversations,
  createOrganization,
  db,
  leads,
  messages,
  orgMembers,
  users,
} from '@reeltor/db';

let mockUserId = '';

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => {
    const [user] = await db
      .select()
      .from(users)
      .where(eq(users.id, mockUserId));
    if (!user) throw new Error('user not found');
    return user;
  },
}));

vi.mock('@/lib/rate-limit', () => ({
  checkRateLimit: async () => ({ allowed: true, count: 1, retryAfter: 0 }),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key: string) => key,
}));

import { GET as getConversationsCsv } from './conversations.csv/route';
import { GET as getLeadsCsv } from './leads.csv/route';

function unique(label: string): string {
  return `${label}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function seedCsvWorkspace() {
  const [manager, agent, viewer] = await db
    .insert(users)
    .values([
      { email: `${unique('csv-manager')}@test.local` },
      { email: `${unique('csv-agent')}@test.local` },
      { email: `${unique('csv-viewer')}@test.local` },
    ])
    .returning();
  if (!manager || !agent || !viewer) throw new Error('CSV users seed failed');

  const { org } = await createOrganization({
    ownerUserId: manager.id,
    name: unique('CSV Team'),
  });
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: agent.id, role: 'agent' },
    { orgId: org.id, userId: viewer.id, role: 'viewer' },
  ]);

  const markers = {
    managerPersonal: unique('manager-personal'),
    managerTeam: unique('manager-team'),
    agentPersonal: unique('agent-personal'),
    agentTeam: unique('agent-team'),
  };
  const [managerPersonal, managerTeam, agentPersonal, agentTeam] = await db
    .insert(conversations)
    .values([
      { userId: manager.id, orgId: null, buyerJid: markers.managerPersonal },
      { userId: manager.id, orgId: org.id, buyerJid: markers.managerTeam },
      { userId: agent.id, orgId: null, buyerJid: markers.agentPersonal },
      { userId: agent.id, orgId: org.id, buyerJid: markers.agentTeam },
    ])
    .returning();
  if (!managerPersonal || !managerTeam || !agentPersonal || !agentTeam) {
    throw new Error('CSV conversations seed failed');
  }

  const rows = [managerPersonal, managerTeam, agentPersonal, agentTeam];
  await db.insert(messages).values(
    rows.map((conversation) => ({
      conversationId: conversation.id,
      direction: 'in' as const,
      bodyText: conversation.buyerJid,
    })),
  );
  await db.insert(leads).values(
    rows.map((conversation) => ({
      userId: conversation.userId,
      orgId: conversation.orgId,
      conversationId: conversation.id,
      buyerJid: conversation.buyerJid,
      state: 'soft' as const,
    })),
  );

  return { manager, agent, viewer, org, markers };
}

async function exportTexts(userId: string) {
  mockUserId = userId;
  const [conversationResponse, leadResponse] = await Promise.all([
    getConversationsCsv(),
    getLeadsCsv(),
  ]);
  expect(conversationResponse.status).toBe(200);
  expect(leadResponse.status).toBe(200);
  return {
    conversations: await conversationResponse.text(),
    leads: await leadResponse.text(),
  };
}

function expectMarkers(
  csv: { conversations: string; leads: string },
  included: string[],
  excluded: string[],
) {
  for (const marker of included) {
    expect(csv.conversations).toContain(marker);
    expect(csv.leads).toContain(marker);
  }
  for (const marker of excluded) {
    expect(csv.conversations).not.toContain(marker);
    expect(csv.leads).not.toContain(marker);
  }
}

describe('conversation and lead CSV workspace scope', () => {
  beforeEach(() => {
    mockUserId = '';
  });

  it('exports only actor Personal rows when Personal is selected', async () => {
    const { manager, markers } = await seedCsvWorkspace();
    await db
      .update(users)
      .set({ activeOrgId: null })
      .where(eq(users.id, manager.id));

    expectMarkers(
      await exportTexts(manager.id),
      [markers.managerPersonal],
      [markers.managerTeam, markers.agentPersonal, markers.agentTeam],
    );
  });

  it('exports the Team aggregate for a manager without same-user Personal rows', async () => {
    const { manager, org, markers } = await seedCsvWorkspace();
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, manager.id));

    expectMarkers(
      await exportTexts(manager.id),
      [markers.managerTeam, markers.agentTeam],
      [markers.managerPersonal, markers.agentPersonal],
    );
  });

  it('keeps a Team agent assigned-only and excludes their Personal rows', async () => {
    const { agent, org, markers } = await seedCsvWorkspace();
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, agent.id));

    expectMarkers(
      await exportTexts(agent.id),
      [markers.agentTeam],
      [markers.agentPersonal, markers.managerPersonal, markers.managerTeam],
    );
  });

  it('exports the same read-only Team aggregate for a viewer', async () => {
    const { viewer, org, markers } = await seedCsvWorkspace();
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, viewer.id));

    expectMarkers(
      await exportTexts(viewer.id),
      [markers.managerTeam, markers.agentTeam],
      [markers.managerPersonal, markers.agentPersonal],
    );
  });
});
