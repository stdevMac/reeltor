import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/client';
import { conversations, users } from '../src/schema';
import { attachAdReferral } from '../src/ad-referral';

async function seed(): Promise<{ userId: string; conversationId: string }> {
  const [u] = await db
    .insert(users)
    .values({ email: `${Math.random().toString(36).slice(2)}@test.local` })
    .returning();
  const [c] = await db
    .insert(conversations)
    .values({ userId: u!.id, buyerJid: '5491100000002@s.whatsapp.net' })
    .returning();
  return { userId: u!.id, conversationId: c!.id };
}

const REFERRAL = {
  ctwaClid: 'ARBc123',
  sourceId: '120200000000000',
  sourceType: 'ad',
  headline: 'Departamentos en Palermo',
  capturedAt: '2026-07-24T12:00:00.000Z',
};

describe('attachAdReferral', () => {
  beforeEach(async () => {
    await db.delete(conversations);
    await db.delete(users);
  });

  it('writes the referral when the conversation has none', async () => {
    const { conversationId } = await seed();
    const changed = await attachAdReferral(conversationId, REFERRAL);
    expect(changed).toBe(true);
    const [row] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
    expect(row?.adReferral?.ctwaClid).toBe('ARBc123');
  });

  it('never overwrites an existing referral (first ad wins)', async () => {
    const { conversationId } = await seed();
    await attachAdReferral(conversationId, REFERRAL);
    const changed = await attachAdReferral(conversationId, { ...REFERRAL, ctwaClid: 'LATER' });
    expect(changed).toBe(false);
    const [row] = await db.select().from(conversations).where(eq(conversations.id, conversationId));
    expect(row?.adReferral?.ctwaClid).toBe('ARBc123');
  });

  it('is a no-op for an unknown conversation', async () => {
    expect(
      await attachAdReferral('00000000-0000-0000-0000-000000000000', REFERRAL),
    ).toBe(false);
  });
});
