import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  createOrganization,
  db,
  inviteToOrganization,
  organizations,
  orgInvitations,
  orgMembers,
  users,
  type User,
} from '@reeltor/db';
import { autoAcceptPendingInvitation } from '@/lib/team-join';

async function seedUser(email?: string): Promise<User> {
  const [u] = await db
    .insert(users)
    .values({ email: email ?? `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  return u!;
}

async function seedOwnerWithTeam() {
  const owner = await seedUser();
  const { org } = await createOrganization({
    ownerUserId: owner.id,
    name: 'Auto Accept Team',
  });
  return { owner, org };
}

describe('auth invite auto-accept', () => {
  beforeEach(async () => {
    await db.delete(orgInvitations);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  it('auto-joins a brand-new user whose email matches a pending invite', async () => {
    const { owner, org } = await seedOwnerWithTeam();
    const email = `fresh-${Math.random().toString(36).slice(2)}@test.local`;
    await inviteToOrganization({
      orgId: org.id,
      email,
      role: 'agent',
      invitedByUserId: owner.id,
    });

    const newUser = await seedUser(email);
    const membership = await autoAcceptPendingInvitation({
      email: newUser.email,
      userId: newUser.id,
    });

    expect(membership).not.toBeNull();
    expect(membership?.orgId).toBe(org.id);
    const [u] = await db
      .select({ activeOrgId: users.activeOrgId })
      .from(users)
      .where(eq(users.id, newUser.id));
    expect(u?.activeOrgId).toBe(org.id);
    const [inv] = await db
      .select({ status: orgInvitations.status })
      .from(orgInvitations)
      .where(eq(orgInvitations.orgId, org.id));
    expect(inv?.status).toBe('accepted');
  });

  it('does nothing when there is no pending invite for the email', async () => {
    const u = await seedUser();
    const membership = await autoAcceptPendingInvitation({
      email: u.email,
      userId: u.id,
    });
    expect(membership).toBeNull();
  });

  it('auth.ts hooks createUser (new users) and NOT signIn (no silent join on login)', () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const src = readFileSync(resolve(here, '../src/auth.ts'), 'utf8');
    expect(src).toContain('autoAcceptPendingInvitation');
    expect(/events\s*:\s*\{[\s\S]*async\s+createUser/.test(src)).toBe(true);
    expect(/async\s+signIn\s*\(/.test(src)).toBe(false);
  });
});
