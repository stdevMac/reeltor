import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ViewingNotification } from '@reeltor/scheduling';

const { state, inserted } = vi.hoisted(() => ({
  state: {
    conv: undefined as { buyerJid: string; mode: string } | undefined,
    keys: new Set<string>(),
    reminderAuthorized: true,
  },
  inserted: [] as Array<Record<string, unknown>>,
}));

vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<typeof import('@reeltor/db')>('@reeltor/db');
  return {
    ...actual,
    withViewingReminderAuthority: async (_: unknown, deliver: () => Promise<void>) => {
      if (state.reminderAuthorized) await deliver();
      return { authorized: state.reminderAuthorized };
    },
    db: {
      select: () => ({
        from: () => ({
          where: () => ({ limit: async () => (state.conv ? [state.conv] : []) }),
        }),
      }),
      insert: () => ({
        values: (row: Record<string, unknown>) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              if (state.keys.has(row.waMessageId as string)) return [];
              state.keys.add(row.waMessageId as string);
              inserted.push(row);
              return [{ ...row, id: 'm1', createdAt: new Date('2026-06-01T10:00:00Z') }];
            },
          }),
        }),
      }),
      update: () => ({ set: () => ({ where: async () => {} }) }),
    },
  };
});

import { postViewingNoticeToWebChat } from '../src/messaging/viewing-web-chat';

const SESSION = '11111111-2222-3333-4444-555555555555';
const base = {
  userId: 'u1',
  viewingId: 'v1',
  buyerJid: `web:${SESSION}`,
  conversationId: 'c1',
  listingId: 'l1',
  startAtIso: '2026-06-08T17:00:00Z',
  listingLabel: 'Av. Siempre Viva 742',
  agentTimezone: 'UTC',
  locale: 'en',
  buyerLocale: 'es',
};
const confirmed: ViewingNotification = {
  ...base,
  kind: 'buyer_decision',
  decision: 'confirmed',
  manageUrl: 'https://app.test/es-AR/vi/abc',
};
const reminder: ViewingNotification = { ...base, kind: 'buyer_reminder' };

describe('postViewingNoticeToWebChat', () => {
  const publish = vi.fn(async (_channel: string, _message: string) => 1);

  beforeEach(() => {
    publish.mockClear();
    inserted.length = 0;
    state.keys.clear();
    state.reminderAuthorized = true;
    state.conv = { buyerJid: `web:${SESSION}`, mode: 'auto' };
  });

  it('posts the decision once, in the buyer language, and pushes it to the open chat', async () => {
    await postViewingNoticeToWebChat(confirmed, publish);
    await postViewingNoticeToWebChat(confirmed, publish);
    expect(inserted).toHaveLength(1);
    expect(inserted[0]).toMatchObject({ conversationId: 'c1', direction: 'out' });
    // `viewing` marks replies that count against the chat's reply limit.
    expect(inserted[0]).not.toHaveProperty('aiMeta.viewing');
    expect(inserted[0]!.bodyText).toMatch(/^¡Confirmado!.*Siempre Viva.*\/vi\/abc$/);
    expect(publish).toHaveBeenCalledOnce();
    expect(publish.mock.calls[0]![0]).toBe(`chat:web:${SESSION}`);
    expect(JSON.parse(publish.mock.calls[0]![1])).toMatchObject({
      id: 'm1',
      direction: 'out',
      bodyText: inserted[0]!.bodyText,
    });
  });

  it('leaves WhatsApp threads and opted-out buyers alone', async () => {
    state.conv = { buyerJid: '54911@s.whatsapp.net', mode: 'auto' };
    await postViewingNoticeToWebChat(confirmed, publish);
    state.conv = { buyerJid: `web:${SESSION}`, mode: 'opted_out' };
    await postViewingNoticeToWebChat(confirmed, publish);
    expect(inserted).toHaveLength(0);
  });

  it('does not remind about a viewing that changed meanwhile', async () => {
    state.reminderAuthorized = false;
    await postViewingNoticeToWebChat(reminder, publish);
    expect(inserted).toHaveLength(0);
    state.reminderAuthorized = true;
    await postViewingNoticeToWebChat(reminder, publish);
    expect(inserted).toHaveLength(1);
  });

  it('survives a failed live push: the message is already in the history', async () => {
    publish.mockRejectedValueOnce(new Error('redis down'));
    await postViewingNoticeToWebChat(confirmed, publish);
    expect(inserted).toHaveLength(1);
  });
});
