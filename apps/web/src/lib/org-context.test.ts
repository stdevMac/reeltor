import { beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, orgMembers, organizations, users } from '@reeltor/db';

/**
 * assertNotViewer (FIX B guard seam) must reject ONLY an active viewer, and be
 * a strict no-op for solo users, managers and agents. It reads the real
 * getOrgContext through getAppOrgContextCached, so we drive it with real rows
 * and only stub ensureUser to select whichever seeded user is "current".
 */

let mockUserId: string;

vi.mock('./ensure-user', () => ({
  ensureUser: async () => {
    const [u] = await db.select().from(users).where(eq(users.id, mockUserId));
    if (!u) throw new Error('user not found');
    return u;
  },
}));

import { assertNotViewer, ViewerReadOnlyError, requireActiveMember, ForbiddenError } from './org-context';

function rnd(): string {
  return Math.random().toString(36).slice(2);
}

async function seedUser(): Promise<string> {
  const [u] = await db.insert(users).values({ email: `${rnd()}@test.local` }).returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

async function seedMember(
  role: 'manager' | 'agent' | 'viewer',
): Promise<string> {
  const ownerId = await seedUser();
  const memberId = role === 'manager' ? ownerId : await seedUser();
  const [org] = await db
    .insert(organizations)
    .values({ name: 'Palermo Realty', slug: `palermo-${rnd()}`, ownerUserId: ownerId })
    .returning();
  if (!org) throw new Error('org seed failed');
  const rows =
    role === 'manager'
      ? [{ orgId: org.id, userId: ownerId, role: 'manager' as const, status: 'active' as const }]
      : [
          { orgId: org.id, userId: ownerId, role: 'manager' as const, status: 'active' as const },
          { orgId: org.id, userId: memberId, role, status: 'active' as const },
        ];
  await db.insert(orgMembers).values(rows);
  await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, memberId));
  return memberId;
}

describe('assertNotViewer', () => {
  beforeEach(async () => {
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  it('is a no-op for a solo user (no active org)', async () => {
    mockUserId = await seedUser();
    const { scope } = await assertNotViewer();
    expect(scope).toEqual({ kind: 'personal', userId: mockUserId });
  });

  it('is a no-op for a manager (owner)', async () => {
    mockUserId = await seedMember('manager');
    const { scope } = await assertNotViewer();
    expect(scope.kind).toBe('organization');
    expect(scope.kind === 'organization' ? scope.role : null).toBe('manager');
  });

  it('is a no-op for an agent member', async () => {
    mockUserId = await seedMember('agent');
    const { scope } = await assertNotViewer();
    expect(scope.kind).toBe('organization');
    expect(scope.kind === 'organization' ? scope.role : null).toBe('agent');
  });

  it('throws ViewerReadOnlyError for an active viewer member', async () => {
    mockUserId = await seedMember('viewer');
    await expect(assertNotViewer()).rejects.toBeInstanceOf(ViewerReadOnlyError);
  });

  it('uses fresh Personal authority even when a Viewer org context was read first', async () => {
    mockUserId = await seedMember('viewer');
    const { getAppOrgContextCached } = await import('./org-context');
    expect((await getAppOrgContextCached()).org?.role).toBe('viewer');
    await db.update(users).set({ activeOrgId: null }).where(eq(users.id, mockUserId));

    await expect(assertNotViewer()).resolves.toMatchObject({
      scope: { kind: 'personal', userId: mockUserId },
    });
  });

  it('rejects fresh Viewer authority even when Personal org context was read first', async () => {
    mockUserId = await seedUser();
    const { getAppOrgContextCached } = await import('./org-context');
    expect((await getAppOrgContextCached()).org).toBeNull();
    const ownerId = await seedUser();
    const [org] = await db.insert(organizations).values({
      name: 'Fresh Viewer Team',
      slug: `fresh-viewer-${rnd()}`,
      ownerUserId: ownerId,
    }).returning();
    if (!org) throw new Error('org seed failed');
    await db.insert(orgMembers).values([
      { orgId: org.id, userId: ownerId, role: 'manager', status: 'active' },
      { orgId: org.id, userId: mockUserId, role: 'viewer', status: 'active' },
    ]);
    await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, mockUserId));

    await expect(assertNotViewer()).rejects.toBeInstanceOf(ViewerReadOnlyError);
  });

  it('does not reconstruct mutation authority from cached OrgContext', async () => {
    const source = await import('node:fs').then((fs) =>
      fs.readFileSync(new URL('./org-context.ts', import.meta.url), 'utf8'),
    );
    const body = source.slice(source.indexOf('export async function assertNotViewer'));
    expect(body).not.toContain('getAppOrgContextCached');
    expect(body).toContain('authorizeWorkspaceMutation');
    expect(body).toContain('scope');
  });
});

describe('requireActiveMember', () => {
  beforeEach(async () => {
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });

  it('rejects a solo user (not in an organization)', async () => {
    mockUserId = await seedUser();
    await expect(requireActiveMember()).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('rejects an active viewer', async () => {
    mockUserId = await seedMember('viewer');
    await expect(requireActiveMember()).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('allows an agent member', async () => {
    mockUserId = await seedMember('agent');
    const { org } = await requireActiveMember();
    expect(org.role).toBe('agent');
  });
});
