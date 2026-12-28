import { describe, it, expect, beforeEach } from 'vitest';
import { eq } from 'drizzle-orm';
import { db } from '../src/client';
import {
  agentProfile,
  conversations,
  leads,
  listingPhotos,
  listings,
  matchScores,
  messages,
  users,
  whatsappSessions,
} from '../src/schema';
import {
  markWaConnected,
  markWaDisconnected,
} from '../src/whatsapp-session-state';

async function seedUser(): Promise<string> {
  const [u] = await db
    .insert(users)
    .values({
      email: `${Math.random().toString(36).slice(2)}@test.local`,
    })
    .returning();
  if (!u) throw new Error('seed failed');
  return u.id;
}

describe('whatsapp session state', () => {
  beforeEach(async () => {
    await db.delete(matchScores);
    await db.delete(leads);
    await db.delete(messages);
    await db.delete(conversations);
    await db.delete(listingPhotos);
    await db.delete(listings);
    await db.delete(agentProfile);
    await db.delete(whatsappSessions);
    await db.delete(users);
  });

  it('markWaConnected creates a row when none exists', async () => {
    const userId = await seedUser();
    await markWaConnected(userId, '5491166666666@s.whatsapp.net', 'evolution');

    const [row] = await db
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, userId));
    expect(row).toBeDefined();
    expect(row!.workJid).toBe('5491166666666@s.whatsapp.net');
    expect(row!.lastConnectedAt).toBeInstanceOf(Date);
    expect(row!.lastDisconnectReason).toBeNull();
  });

  it('markWaConnected clears the prior disconnect reason on reconnect', async () => {
    const userId = await seedUser();
    await markWaDisconnected(userId, 'logged out');
    await markWaConnected(userId, '5491166666666@s.whatsapp.net', 'evolution');

    const [row] = await db
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, userId));
    expect(row!.lastDisconnectReason).toBeNull();
    expect(row!.workJid).toBe('5491166666666@s.whatsapp.net');
  });

  it('markWaDisconnected sets the reason without touching workJid or lastConnectedAt', async () => {
    const userId = await seedUser();
    await markWaConnected(userId, '5491166666666@s.whatsapp.net', 'evolution');
    const [before] = await db
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, userId));

    await markWaDisconnected(userId, 'connection_failure: stream errored');

    const [after] = await db
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, userId));
    expect(after!.lastDisconnectReason).toBe(
      'connection_failure: stream errored',
    );
    expect(after!.workJid).toBe(before!.workJid);
    expect(after!.lastConnectedAt?.getTime()).toBe(
      before!.lastConnectedAt?.getTime(),
    );
  });

  it('markWaDisconnected creates a row if none exists (e.g. failed before any connect)', async () => {
    const userId = await seedUser();
    await markWaDisconnected(userId, 'auth_failed');

    const [row] = await db
      .select()
      .from(whatsappSessions)
      .where(eq(whatsappSessions.userId, userId));
    expect(row).toBeDefined();
    expect(row!.lastDisconnectReason).toBe('auth_failed');
    expect(row!.workJid).toBeNull();
    expect(row!.lastConnectedAt).toBeNull();
  });

  it('only the agent can undo their own Disconnect, not a late event', async () => {
    const userId = await seedUser();
    const read = async () =>
      (
        await db
          .select()
          .from(whatsappSessions)
          .where(eq(whatsappSessions.userId, userId))
      )[0]!;
    expect(await markWaConnected(userId, '5491166666666@s.whatsapp.net', 'evolution')).toBe(true);
    await markWaDisconnected(userId, 'manual_disconnect');
    expect(await markWaConnected(userId, '5491166666666@s.whatsapp.net', 'evolution')).toBe(false);
    await markWaDisconnected(userId, 'logged_out');
    expect((await read()).lastDisconnectReason).toBe('manual_disconnect');
  });
});
