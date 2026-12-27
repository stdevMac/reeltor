import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { OpenRouterClient } from '@reeltor/conversation';
import { touchupImage } from '@reeltor/media/touchup';
import {
  db,
  getWorkspaceMutationStatus,
  orgMembers,
  organizations,
  setActiveOrg,
  users,
  workspaceMutationFences,
  WorkspaceMutationInProgressError,
} from '@reeltor/db';
import {
  acquireProviderOperation,
  beginProviderOperation,
  classifyProviderFailure,
  deterministicProviderKey,
  finalizeProviderOperation,
  KnownProviderFailure,
  settleProviderFailure,
} from './provider-mutation';

async function seedAgent() {
  const [owner, member] = await db.insert(users).values([
    { email: `provider-owner-${crypto.randomUUID()}@test.local` },
    { email: `provider-member-${crypto.randomUUID()}@test.local` },
  ]).returning();
  if (!owner || !member) throw new Error('seed failed');
  const [org] = await db.insert(organizations).values({
    ownerUserId: owner.id,
    name: 'Provider Fence',
    slug: `provider-${crypto.randomUUID()}`,
  }).returning();
  if (!org) throw new Error('org seed failed');
  await db.insert(orgMembers).values([
    { orgId: org.id, userId: owner.id, role: 'manager' },
    { orgId: org.id, userId: member.id, role: 'agent' },
  ]);
  await db.update(users).set({ activeOrgId: org.id }).where(eq(users.id, member.id));
  return { owner, member, org };
}

describe('provider mutation barrier', () => {
  beforeEach(async () => {
    await db.delete(workspaceMutationFences);
    await db.update(users).set({ activeOrgId: null });
    await db.delete(orgMembers);
    await db.delete(organizations);
    await db.delete(users);
  });
  afterEach(async () => {
    await db.delete(workspaceMutationFences);
  });

  it('lease wins: workspace switch cannot cross a provider call or stale-finalize', async () => {
    const { member, org } = await seedAgent();
    const lease = await acquireProviderOperation({
      userId: member.id,
      kind: 'stripe_checkout',
      operationKey: crypto.randomUUID(),
    });
    await beginProviderOperation(lease);
    await expect(setActiveOrg({ userId: member.id, orgId: null }))
      .rejects.toBeInstanceOf(WorkspaceMutationInProgressError);
    await finalizeProviderOperation(lease, async (_tx, scope) => {
      expect(scope.kind).toBe('organization');
      if (scope.kind === 'organization') expect(scope.orgId).toBe(org.id);
    });
    await expect(setActiveOrg({ userId: member.id, orgId: null })).resolves.toBeUndefined();
  });

  it('transition wins: the lease captures the post-switch Personal scope', async () => {
    const { member } = await seedAgent();
    await setActiveOrg({ userId: member.id, orgId: null });
    const lease = await acquireProviderOperation({
      userId: member.id,
      kind: 'stripe_portal',
      operationKey: crypto.randomUUID(),
    });
    expect(lease.scope).toEqual({ kind: 'personal', userId: member.id });
  });

  it('known provider rejection releases, while response loss quarantines', async () => {
    const user = (await db.insert(users).values({
      email: `provider-${crypto.randomUUID()}@test.local`,
    }).returning())[0]!;
    const known = await acquireProviderOperation({
      userId: user.id, kind: 'stripe_portal', operationKey: crypto.randomUUID(),
    });
    await beginProviderOperation(known);
    await expect(settleProviderFailure(known, new KnownProviderFailure('declined')))
      .resolves.toBe('known_failure');
    expect((await getWorkspaceMutationStatus(user.id)).state).toBe('idle');

    const unknown = await acquireProviderOperation({
      userId: user.id, kind: 'stripe_checkout', operationKey: crypto.randomUUID(),
    });
    await beginProviderOperation(unknown);
    await expect(settleProviderFailure(unknown, new TypeError('connection reset')))
      .resolves.toBe('outcome_unknown');
    expect(await getWorkspaceMutationStatus(user.id)).toMatchObject({
      state: 'active', phase: 'resolution_required', kind: 'stripe_checkout',
    });
  });

  it('derives stable provider keys and classifies explicit 4xx only as known', () => {
    expect(deterministicProviderKey(['stripe', 'u1', 'price', 'intent']))
      .toBe(deterministicProviderKey(['stripe', 'u1', 'price', 'intent']));
    expect(classifyProviderFailure({ statusCode: 422 })).toBe('known_failure');
    expect(classifyProviderFailure({ statusCode: 500 })).toBe('outcome_unknown');
    expect(classifyProviderFailure(new TypeError('fetch failed'))).toBe('outcome_unknown');
  });
});

describe('provider failure classification contracts', () => {
  it('classifies the real OpenRouter chat 4xx error shape as a known rejection', async () => {
    const client = new OpenRouterClient({
      apiKey: 'test-key',
      maxAttempts: 1,
      fetchImpl: async () =>
        new Response('{"error":"invalid request"}', { status: 400 }),
    });

    const error = await client.complete({ system: 'system', user: 'user' }).then(
      () => null,
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(Error);
    expect(classifyProviderFailure(error)).toBe('known_failure');
  });

  it('classifies the real OpenRouter image 4xx error shape as a known rejection', async () => {
    const error = await touchupImage({
      imageBytes: Buffer.from('photo'),
      filename: 'photo.jpg',
      model: 'google/gemini-2.5-flash-image-preview',
      apiKey: 'test-key',
      fetchImpl: async () =>
        new Response('{"error":"invalid image"}', { status: 422 }),
    }).then(
      () => null,
      (cause: unknown) => cause,
    );

    expect(error).toBeInstanceOf(Error);
    expect(classifyProviderFailure(error)).toBe('known_failure');
  });

  it('releases when the request can never have reached the provider', async () => {
    const refused = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
    });
    expect(classifyProviderFailure(refused)).toBe('known_failure');
    const timedOut = Object.assign(new TypeError('fetch failed'), {
      cause: Object.assign(new Error('reset'), { code: 'ECONNRESET' }),
    });
    expect(classifyProviderFailure(timedOut)).toBe('outcome_unknown');
  });

  it('treats a missing image model as a known failure, not a lost response', async () => {
    const previous = {
      LLM_IMAGE_MODEL: process.env.LLM_IMAGE_MODEL,
      OPENROUTER_IMAGE_MODEL: process.env.OPENROUTER_IMAGE_MODEL,
    };
    delete process.env.LLM_IMAGE_MODEL;
    delete process.env.OPENROUTER_IMAGE_MODEL;
    try {
      const error = await touchupImage({
        imageBytes: Buffer.from('photo'),
        filename: 'photo.jpg',
        preset: 'declutter',
      }).then(() => null, (cause: unknown) => cause);
      expect(error).toBeInstanceOf(Error);
      expect(classifyProviderFailure(error)).toBe('known_failure');
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value !== undefined) process.env[key] = value;
      }
    }
  });
});
