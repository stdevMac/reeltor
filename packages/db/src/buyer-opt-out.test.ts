import { afterEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from './client';
import { buyerOptedOut } from './buyer-opt-out';
import { conversations, leads, users } from './schema';

const PHONE = '15550000001@s.whatsapp.net';
const OTHER = '15550000002@s.whatsapp.net';
let userId = '';

afterEach(async () => {
  await db.delete(users).where(eq(users.id, userId));
});

/** OTHER was merged into the lead on PHONE; one thread per given address. */
async function seed(threads: Record<string, 'auto' | 'opted_out'>) {
  const [u] = await db
    .insert(users)
    .values({ email: `${crypto.randomUUID()}@test.local` })
    .returning();
  userId = u!.id;
  const ids: Record<string, string> = {};
  for (const [buyerJid, mode] of Object.entries(threads)) {
    const [c] = await db.insert(conversations).values({ userId, buyerJid, mode }).returning();
    ids[buyerJid] = c!.id;
  }
  const [open] = await db.insert(leads).values({ userId, buyerJid: PHONE }).returning();
  const [merged] = await db
    .insert(leads)
    .values({
      userId,
      buyerJid: OTHER,
      conversationId: ids['web:chat'] ?? null,
      mergedIntoLeadId: open!.id,
    })
    .returning();
  // Merged twice over: the chain counts too.
  await db
    .insert(leads)
    .values({ userId, buyerJid: 'tg:1', mergedIntoLeadId: merged!.id });
  return ids;
}
const ask = (buyerJid: string, conversationId: string | null = null) =>
  buyerOptedOut(db, { userId, orgId: null, buyerJid, conversationId });

describe('buyerOptedOut', () => {
  it.each([PHONE, OTHER, 'tg:1', 'web:chat'])(
    'counts a STOP on %s for every address of the person',
    async (stopped) => {
      await seed({ [stopped]: 'opted_out' });
      expect(await ask(PHONE)).toBe(true);
      expect(await ask(OTHER)).toBe(true);
    },
  );

  it('ignores open threads and other buyers', async () => {
    const ids = await seed({ [PHONE]: 'auto', '15550000009@s.whatsapp.net': 'opted_out' });
    expect(await ask(PHONE, ids[PHONE])).toBe(false);
  });
});
