import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { expect, it, vi } from 'vitest';
import { db, leads, users } from '@reeltor/db';

const ensureUser = vi.hoisted(() => vi.fn());
vi.mock('@/lib/ensure-user', () => ({ ensureUser }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));

import { updateLeadPreferencesAction, updateLeadStateAction } from './_actions';

it('keeps half baths, and whole beds', async () => {
  const [agent] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@test.local` })
    .returning();
  ensureUser.mockResolvedValue(agent);
  const [lead] = await db
    .insert(leads)
    .values({ userId: agent!.id, buyerJid: `web:${randomUUID()}`, state: 'soft', preferences: {} })
    .returning();
  for (const [field, value] of [['baths', '2.5'], ['beds', '3']]) {
    const form = new FormData();
    form.set('value', value!);
    await updateLeadPreferencesAction('en', lead!.id, field!, form);
  }
  const [saved] = await db.select().from(leads).where(eq(leads.id, lead!.id));
  expect(saved!.preferences).toMatchObject({ baths: 2.5, beds: 3, agentSetFields: ['baths', 'beds'] });

  const form = new FormData();
  form.set('value', '');
  await updateLeadPreferencesAction('en', lead!.id, 'baths', form);
  form.set('state', 'soft');
  await updateLeadStateAction('en', lead!.id, form);
  const [then] = await db.select().from(leads).where(eq(leads.id, lead!.id));
  expect(then!.preferences).toEqual({ beds: 3, agentSetFields: ['beds', 'state'] });
});

it('reads a budget with thousands separators, and refuses what it cannot read', async () => {
  const [agent] = await db.insert(users).values({ email: `${randomUUID()}@test.local` }).returning();
  ensureUser.mockResolvedValue(agent);
  const [lead] = await db
    .insert(leads)
    .values({ userId: agent!.id, buyerJid: `web:${randomUUID()}`, state: 'soft', preferences: {} })
    .returning();
  const type = (value: string) => {
    const form = new FormData();
    form.set('value', value);
    return updateLeadPreferencesAction('en', lead!.id, 'budgetMaxUsd', form);
  };
  const saved = async () =>
    (await db.select().from(leads).where(eq(leads.id, lead!.id)))[0]!.preferences?.budgetMaxUsd;
  await type('250.000');
  expect(await saved()).toBe(250_000);
  await expect(type('1.5M')).rejects.toThrow('invalid_value');
  expect(await saved()).toBe(250_000);
});
