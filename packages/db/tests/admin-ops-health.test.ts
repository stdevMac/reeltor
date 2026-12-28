import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '../src/client';
import { conversations, messages, users, whatsappSessions } from '../src/schema';
import { queryWhatsappInboundFreshness } from '../src/admin-ops';

vi.stubEnv('WA_TRANSPORT', 'evolution');
vi.stubEnv('EVOLUTION_API_URL', 'http://evolution.test');
vi.stubEnv('EVOLUTION_API_KEY', 'k');

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({ email: `${randomUUID()}@test.local` })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

const PAIRED = {
  workJid: '5491100000000@s.whatsapp.net',
  lastConnectedAt: new Date(),
  lastDisconnectReason: null as string | null,
};

describe('queryWhatsappInboundFreshness', () => {
  beforeEach(async () => {
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(whatsappSessions);
    await db.delete(users);
  });

  it('reports a paired session with no inbound as null lastInboundAt', async () => {
    const userId = await seedUser();
    await db.insert(whatsappSessions).values({ userId, ...PAIRED });
    const rows = await queryWhatsappInboundFreshness(50);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId, connected: true, lastInboundAt: null });
  });

  it('reports the newest inbound message timestamp', async () => {
    const userId = await seedUser();
    await db.insert(whatsappSessions).values({ userId, ...PAIRED });
    const [conv] = await db
      .insert(conversations)
      .values({ userId, buyerJid: '5491100000000@s.whatsapp.net' })
      .returning();
    const older = new Date(Date.now() - 7_200_000);
    const newer = new Date(Date.now() - 600_000);
    await db.insert(messages).values([
      { conversationId: conv!.id, direction: 'in', bodyText: 'hola', createdAt: older },
      { conversationId: conv!.id, direction: 'in', bodyText: 'hola de nuevo', createdAt: newer },
      { conversationId: conv!.id, direction: 'out', bodyText: 'respuesta', createdAt: new Date() },
      // Sent from the website form: says nothing about the number.
      {
        conversationId: conv!.id,
        direction: 'in',
        bodyText: 'consulta',
        aiMeta: { source: 'public_site_contact' },
        createdAt: new Date(),
      },
    ]);
    const rows = await queryWhatsappInboundFreshness(50);
    expect(rows[0]?.lastInboundAt?.getTime()).toBe(newer.getTime());
  });

  it('keeps each session separate, so one busy agent cannot hide another outage', async () => {
    const busy = await seedUser();
    const silent = await seedUser();
    await db.insert(whatsappSessions).values([
      { userId: busy, ...PAIRED },
      { userId: silent, ...PAIRED },
    ]);
    const [conv] = await db
      .insert(conversations)
      .values({ userId: busy, buyerJid: '5491100000000@s.whatsapp.net' })
      .returning();
    await db
      .insert(messages)
      .values({ conversationId: conv!.id, direction: 'in', bodyText: 'hola' });
    const rows = await queryWhatsappInboundFreshness(50);
    expect(rows.find((r) => r.userId === busy)?.lastInboundAt).toBeInstanceOf(Date);
    expect(rows.find((r) => r.userId === silent)?.lastInboundAt).toBeNull();
  });

  it('marks a disconnected session as not connected', async () => {
    const userId = await seedUser();
    await db
      .insert(whatsappSessions)
      .values({ ...PAIRED, userId, lastDisconnectReason: 'logged_out' });
    const rows = await queryWhatsappInboundFreshness(50);
    expect(rows[0]?.connected).toBe(false);
  });

  it('marks a row that never completed the handshake as not connected', async () => {
    const userId = await seedUser();
    await db
      .insert(whatsappSessions)
      .values({ ...PAIRED, userId, lastConnectedAt: null });
    const rows = await queryWhatsappInboundFreshness(50);
    expect(rows[0]?.connected).toBe(false);
  });
});
