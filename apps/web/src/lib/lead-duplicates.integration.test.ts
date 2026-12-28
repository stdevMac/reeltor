import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { db, leads, users } from '@reeltor/db';
import { findDuplicateCandidates } from './lead-duplicates';

it('finds the same phone or name in a bank of any size', async () => {
  const [agent] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@test.local` })
    .returning();
  const base = { userId: agent!.id, state: 'soft' as const };
  await db.insert(leads).values(
    Array.from({ length: 260 }, (_, n) => ({
      ...base,
      buyerJid: `54911${10_000_000 + n}@s.whatsapp.net`,
      preferences: { name: `Contacto ${n}` },
    })),
  );
  const [phone, name, subject] = await db
    .insert(leads)
    .values([
      { ...base, buyerJid: '5491177778888@s.whatsapp.net', preferences: {} },
      { ...base, buyerJid: `web:${randomUUID()}`, preferences: { name: 'josé  PÉREZ' } },
      {
        ...base,
        buyerJid: `web:${randomUUID()}`,
        preferences: { name: 'Jose Perez', phone: '+54 9 11 7777-8888' },
      },
    ])
    .returning();
  const found = await findDuplicateCandidates(agent!.id, subject!.id);
  expect(found.map((c) => [c.id, c.score])).toEqual([
    [phone!.id, 100],
    [name!.id, 40],
  ]);
  // The name of one without a phone, and one with neither.
  expect((await findDuplicateCandidates(agent!.id, name!.id)).map((c) => c.id)).toEqual([
    subject!.id,
  ]);
  const [bot] = await db
    .insert(leads)
    .values({ ...base, buyerJid: 'tg:1234567', preferences: {} })
    .returning();
  expect(await findDuplicateCandidates(agent!.id, bot!.id)).toEqual([]);
});
