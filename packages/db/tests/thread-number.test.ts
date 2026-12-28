import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { inArray } from 'drizzle-orm';
import {
  conversations,
  db,
  markWaConnected,
  markWaDisconnected,
  messages,
  organizations,
  orgMembers,
  threadNumberAgent,
  users,
} from '../src';

vi.stubEnv('WA_TRANSPORT', 'evolution');
vi.stubEnv('EVOLUTION_API_URL', 'http://evolution.test');
vi.stubEnv('EVOLUTION_API_KEY', 'k');

const userIds: string[] = [];
const orgIds: string[] = [];

afterEach(async () => {
  if (orgIds.length) {
    await db.delete(conversations).where(inArray(conversations.orgId, orgIds));
    await db.delete(orgMembers).where(inArray(orgMembers.orgId, orgIds));
    await db.delete(organizations).where(inArray(organizations.id, orgIds));
  }
  await db.delete(users).where(inArray(users.id, userIds));
  userIds.length = 0;
  orgIds.length = 0;
});

async function seedUser() {
  const [user] = await db
    .insert(users)
    .values({ email: `number-${randomUUID()}@test.local` })
    .returning();
  userIds.push(user!.id);
  return user!.id;
}

it('answers from the number of the latest message while it works, else from the holder’s', async () => {
  const [boss, first, holder, outsider] = [
    await seedUser(),
    await seedUser(),
    await seedUser(),
    await seedUser(),
  ];
  const orgId = randomUUID();
  orgIds.push(orgId);
  await db
    .insert(organizations)
    .values({ id: orgId, ownerUserId: boss, name: 'Team', slug: `number-${orgId}` });
  await db.insert(orgMembers).values([
    { orgId, userId: boss, role: 'manager' },
    { orgId, userId: first, role: 'agent' },
    { orgId, userId: holder, role: 'agent' },
  ]);
  const [thread] = await db
    .insert(conversations)
    .values({ userId: holder, orgId, buyerJid: `${randomUUID()}@s.whatsapp.net` })
    .returning();
  const receive = (receivedBy: string, minute: number) =>
    db.insert(messages).values({
      conversationId: thread!.id,
      direction: 'in',
      bodyText: 'Hi',
      aiMeta: { receivedBy },
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute)),
    });
  const number = () => threadNumberAgent(db, thread!);

  // Nothing says which number was used.
  expect(await number()).toBe(holder);
  await receive(first, 1);
  expect(await number()).toBe(holder);
  await markWaConnected(first, `${randomUUID()}@s.whatsapp.net`, 'evolution');
  expect(await number()).toBe(first);
  await markWaDisconnected(first, 'logged_out');
  expect(await number()).toBe(holder);

  await markWaConnected(first, `${randomUUID()}@s.whatsapp.net`, 'evolution');
  await receive(holder, 2);
  expect(await number()).toBe(holder);
  // Somebody who is not in the team never answers for it.
  await markWaConnected(outsider, `${randomUUID()}@s.whatsapp.net`, 'evolution');
  await receive(outsider, 3);
  expect(await number()).toBe(holder);
});
