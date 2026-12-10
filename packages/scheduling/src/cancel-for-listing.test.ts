import { randomUUID } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import { db, users, listings } from '@reeltor/db';
import { requestViewing, cancelViewingsForListing } from './booking';

async function newUser(): Promise<string> {
  const rows = await db.insert(users).values({ email: `cfl-${randomUUID()}@t.io` }).returning();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return rows[0]!.id;
}

async function newListing(userId: string): Promise<string> {
  const rows = await db
    .insert(listings)
    .values({
      userId,
      slug: `cfl-${randomUUID()}`,
      status: 'active',
      addressFull: '123 Test St',
    })
    .returning();
  // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
  return rows[0]!.id;
}

describe('cancelViewingsForListing', () => {
  it('cancels a future pending viewing for the listing', async () => {
    const userId = await newUser();
    const listingId = await newListing(userId);
    const future = new Date(Date.now() + 24 * 3.6e6);
    const res = await requestViewing({
      userId, listingId, conversationId: null, buyerJid: 'j@s.whatsapp.net',
      buyerName: 'Ana', buyerWhatsappE164: '+5491150000000',
      startAt: future, endAt: new Date(future.getTime() + 30 * 60_000),
      source: 'public_page', holdExpiryHours: 24,
    });
    expect(res.ok).toBe(true);

    const cancelled = await cancelViewingsForListing(userId, listingId, new Date());
    expect(cancelled).toHaveLength(1);
    // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
    expect(cancelled[0]!.status).toBe('cancelled');
  });

  it('leaves past viewings untouched', async () => {
    const userId = await newUser();
    const listingId = await newListing(userId);
    const past = new Date(Date.now() - 48 * 3.6e6);
    await requestViewing({
      userId, listingId, conversationId: null, buyerJid: 'j@s.whatsapp.net',
      buyerName: 'Past', buyerWhatsappE164: '+5491150000001',
      startAt: past, endAt: new Date(past.getTime() + 30 * 60_000),
      source: 'public_page', holdExpiryHours: 24,
    });
    const cancelled = await cancelViewingsForListing(userId, listingId, new Date());
    expect(cancelled).toHaveLength(0);
  });
});
