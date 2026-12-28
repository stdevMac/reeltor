import { describe, expect, it, vi } from 'vitest';
import { FakeTransport, type TelegramTransport } from '@reeltor/messaging';
import { buildAgentNewRequestOutboxEvent } from '../src/messaging/composition';
import {
  alreadyEmailed,
  CompositeMessagingTransport,
  routeAgentMessage,
} from '../src/messaging/runtime';
import { createDurableWaOutboundHandler } from '../src/messaging/wa-outbound-bridge';
import type { ViewingSenders } from '../src/messaging/viewing-notify-subscriber';

describe('routeAgentMessage', () => {
  const msg = { userId: 'u1', text: 'aviso' };
  const senders = {
    sendToJid: vi.fn(async () => {}),
  } as unknown as ViewingSenders;

  it('emails an agent who has no personal number', async () => {
    const fallbackEmail = vi.fn(async () => {});
    const result = await routeAgentMessage(msg, {
      getSenders: () => senders,
      getPersonalJid: () => undefined,
      hasLiveTransport: () => true,
      fallbackEmail,
    });
    expect(result).toBe('delivered');
    expect(fallbackEmail).toHaveBeenCalledWith('u1', 'aviso');
  });

  it('hands over the provider id, from the template too', async () => {
    const onSent = vi.fn(async () => {});
    const deps = {
      getPersonalJid: () => '5491199999999@s.whatsapp.net',
      hasLiveTransport: () => true,
      sendTemplate: async () => 'wamid.tpl',
      onSent,
    };
    const send = (sendToJid: () => Promise<string>) =>
      routeAgentMessage(msg, {
        ...deps,
        getSenders: () => ({ sendToJid }) as unknown as ViewingSenders,
      });
    await send(async () => 'wamid.text');
    await send(async () => {
      throw Object.assign(new Error('131047'), { code: 131047 });
    });
    expect(onSent.mock.calls).toEqual([['wamid.text'], ['wamid.tpl']]);
  });

  it('emails while the transport is down', async () => {
    const fallbackEmail = vi.fn(async () => {});
    await routeAgentMessage(msg, {
      getSenders: () => senders,
      getPersonalJid: () => '5491199999999@s.whatsapp.net',
      hasLiveTransport: () => false,
      fallbackEmail,
    });
    expect(fallbackEmail).toHaveBeenCalledTimes(1);
  });

  it('fails when the email fails too, so the job is retried', async () => {
    await expect(
      routeAgentMessage(msg, {
        getSenders: () => undefined,
        getPersonalJid: () => undefined,
        hasLiveTransport: () => false,
        fallbackEmail: async () => {
          throw new Error('smtp down');
        },
      }),
    ).rejects.toThrow('smtp down');
  });
});

describe('alreadyEmailed', () => {
  const data = (kind: string, emailedSeparately?: boolean) =>
    ({ notification: { kind }, emailedSeparately }) as never;

  it('skips only the second email about the same request', () => {
    const telegramOnly = { waTransport: 'disabled' as const };
    expect(alreadyEmailed(data('agent_new_request', true), telegramOnly)).toBe(true);
    expect(alreadyEmailed(data('agent_new_request'), telegramOnly)).toBe(false);
    expect(alreadyEmailed(data('agent_reminder', true), telegramOnly)).toBe(false);
    expect(
      alreadyEmailed(data('agent_new_request', true), { waTransport: 'evolution' }),
    ).toBe(false);
  });
});

describe('a queued reply while the transport is replaced', () => {
  it('is retried, not marked as failed', async () => {
    const transport = new FakeTransport({ ownJid: 'me@s.whatsapp.net' });
    await transport.connect();
    let live: FakeTransport | null = transport;
    const markFailed = vi.fn(async () => {});
    const manualDelivery = vi.fn();
    const handle = createDurableWaOutboundHandler({
      userId: 'u1',
      messages: {} as never,
      getTransport: () => live,
      manualDelivery,
      markFailed,
      jitter: {
        minMs: 1,
        maxMs: 1,
        sleep: async () => {
          live = null;
        },
      },
    });
    await expect(
      handle({
        kind: 'agent_reply',
        buyerJid: '5491122223333@s.whatsapp.net',
        text: 'hola',
        conversationId: 'c1',
        listingId: null,
        messageId: 'm1',
      }),
    ).rejects.toThrow('not connected');
    expect(manualDelivery).not.toHaveBeenCalled();
    expect(markFailed).not.toHaveBeenCalled();
  });
});

describe('CompositeMessagingTransport', () => {
  it('rejects a carousel the channel cannot send', async () => {
    const wa = new FakeTransport();
    Object.assign(wa, { sendCarousel: undefined });
    const transport = new CompositeMessagingTransport({
      wa,
      telegram: new FakeTransport() as unknown as TelegramTransport,
      attachTelegramInbound: false,
    });
    await expect(
      transport.sendCarousel('5491122223333@s.whatsapp.net', 'x', []),
    ).rejects.toThrow('does not support sendCarousel');
  });
});

describe('viewing request booked in chat', () => {
  it('emails the agent even when the buyer has no name', () => {
    const { payload } = buildAgentNewRequestOutboxEvent({
      viewingId: 'v1',
      userId: 'u1',
      listingLabel: 'Recoleta',
      buyerName: null,
      startAt: new Date('2026-08-08T17:00:00Z'),
      endAt: new Date('2026-08-08T17:30:00Z'),
      personalE164: null,
      agentDisplayName: 'Caro',
      agentTimezone: 'UTC',
      ownerLocale: 'es-AR',
      ownerEmail: 'caro@example.com',
      appUrl: 'https://example.com',
    });
    expect(payload.email).toMatchObject({
      to: 'caro@example.com',
      buyerName: 'Un comprador',
    });
    expect(payload.emailDelivery?.state).toBe('pending');
  });
});
