import { beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { db, jobOutbox, listings, users, viewings } from '@reeltor/db';
import { cancelListingViewingsAndNotify } from './cancel-listing-viewings';

describe('cancelListingViewingsAndNotify', () => {
  beforeEach(async () => {
    await db.delete(jobOutbox);
    await db.delete(viewings);
  });

  it('does not send the buyer an address the agent hid', async () => {
    const [user] = await db
      .insert(users)
      .values({ email: `${crypto.randomUUID()}@test.local`, locale: 'es-AR' })
      .returning();
    const [listing] = await db
      .insert(listings)
      .values({
        userId: user!.id,
        slug: crypto.randomUUID(),
        addressFull: 'Arce 950, 3B',
        addressPublicPart: 'Arce al 900',
        neighborhood: 'Palermo',
        propertyType: 'apartment',
        fieldVisibility: { addressPublicPart: 'private' },
      })
      .returning();
    const startAt = new Date(Date.now() + 86_400_000);
    await db.insert(viewings).values({
      userId: user!.id,
      listingId: listing!.id,
      buyerJid: '5491155551234@s.whatsapp.net',
      startAt,
      endAt: new Date(startAt.getTime() + 1_800_000),
      status: 'pending',
      source: 'public_page',
    });

    await cancelListingViewingsAndNotify({
      userId: user!.id,
      listingId: listing!.id,
    });

    const [notice] = await db
      .select()
      .from(jobOutbox)
      .where(eq(jobOutbox.topic, 'viewing-notification'));
    expect(notice!.payload).toMatchObject({
      notification: {
        decision: 'cancelled',
        listingLabel: 'Departamento en Palermo',
      },
    });
    expect(JSON.stringify(notice!.payload)).not.toContain('Arce');
  });
});
