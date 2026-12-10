import { eq, inArray } from 'drizzle-orm';
import { db } from './client';
import { organizations, orgMembers, users } from './schema';
import { createOrganization, inviteToOrganization, setMemberCaps } from './org';

const ORG_NAME = 'Recoleta Realty';
const MANAGER_EMAIL = 'emily.chen@reeltor.local';
const DEMO_AGENTS = [
  { email: 'sofia.green@reeltor.local', name: 'Sofía Green', cap: null },
  { email: 'diego.ramos@reeltor.local', name: 'Diego Ramos', cap: 3 },
];
const PENDING_INVITE_EMAIL = 'nuevo.agente@recoleta.com';

export async function seedBrokerage(): Promise<void> {
  process.stdout.write('\n▸ brokerage: Recoleta Realty (emily = manager)\n');

  const [manager] = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.email, MANAGER_EMAIL));
  if (!manager) {
    process.stdout.write('  brokerage: manager persona missing, skipping\n');
    return;
  }

  await db
    .delete(organizations)
    .where(eq(organizations.ownerUserId, manager.id));
  const demoEmails = DEMO_AGENTS.map((a) => a.email);
  await db.delete(users).where(inArray(users.email, demoEmails));
  await db
    .update(users)
    .set({ activeOrgId: null })
    .where(eq(users.id, manager.id));

  const { org } = await createOrganization({
    ownerUserId: manager.id,
    name: ORG_NAME,
  });

  for (const a of DEMO_AGENTS) {
    const [u] = await db
      .insert(users)
      .values({ email: a.email, name: a.name })
      .returning();
    if (!u) continue;
    await db
      .insert(orgMembers)
      .values({ orgId: org.id, userId: u.id, role: 'agent' });
    await db
      .update(users)
      .set({ activeOrgId: org.id })
      .where(eq(users.id, u.id));
    if (a.cap !== null) {
      await setMemberCaps({
        orgId: org.id,
        userId: u.id,
        caps: { video: a.cap },
        actorUserId: manager.id,
      });
    }
  }

  await inviteToOrganization({
    orgId: org.id,
    email: PENDING_INVITE_EMAIL,
    role: 'agent',
    invitedByUserId: manager.id,
  });

  process.stdout.write(
    `  ✓ ${DEMO_AGENTS.length} agents · 1 pending invite\n`,
  );
}
