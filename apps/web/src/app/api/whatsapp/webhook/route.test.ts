import { createHmac } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const publishedInbounds: Array<{ userId: string; text: string }> = [];
const publishedEvents: Array<{ userId: string; event: unknown }> = [];

vi.mock('@/lib/wa-inbound-redis', () => ({
  waInboundPublisher: () => ({
    publishInbound: vi.fn(async (userId: string, msg: { text: string }) => {
      publishedInbounds.push({ userId, text: msg.text });
      return 1;
    }),
  }),
  waInboundBacklog: () => ({
    push: vi.fn(async () => {}),
  }),
}));

vi.mock('@/lib/wa-control', () => ({
  waPublisher: {
    publishEvent: vi.fn(async (userId: string, event: unknown) => {
      publishedEvents.push({ userId, event });
    }),
    publishCommand: vi.fn(async () => {}),
  },
}));

const { recordWaDeliveryFailure } = vi.hoisted(() => ({
  recordWaDeliveryFailure: vi.fn(async () => {}),
}));
vi.mock('@/lib/wa-delivery-failures', () => ({ recordWaDeliveryFailure }));

const AGENT_USER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

vi.mock('@reeltor/db', () => ({
  whatsappSessions: { userId: 'user_id', phoneNumberId: 'phone_number_id' },
  agentProfile: { userId: 'user_id', slug: 'slug', createdAt: 'created_at' },
  markWaConnected: vi.fn(async () => {}),
  markWaDisconnected: vi.fn(async () => {}),
  getSettings: vi.fn(async (keys: string[]) => {
    const out: Record<string, string | undefined> = {};
    for (const k of keys) out[k] = process.env[k];
    return out;
  }),
  db: {
    select: vi.fn(() => ({
      from: () => ({
        where: () => ({
          limit: async () => [{ userId: AGENT_USER_ID }],
        }),
        orderBy: () => ({
          limit: async () => [{ userId: AGENT_USER_ID }],
        }),
        limit: async () => [{ userId: AGENT_USER_ID }],
      }),
    })),
  },
}));

describe('Meta Cloud, Evolution, and Telegram webhook routes', () => {
  beforeEach(() => {
    publishedInbounds.length = 0;
    publishedEvents.length = 0;
    process.env.WA_META_VERIFY_TOKEN = 'verify-tok-1';
    process.env.WA_META_APP_SECRET = 'meta-secret-1';
    process.env.EVOLUTION_API_KEY = 'evo-api-key-1';
    process.env.TELEGRAM_MODE = 'webhook';
    process.env.TELEGRAM_WEBHOOK_SECRET = 'tg-sec-1';
  });

  it('Meta GET verifies hub.challenge and rejects wrong verify token', async () => {
    const { GET } = await import('./route');
    const okRes = await GET(
      new Request(
        'http://localhost/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=verify-tok-1&hub.challenge=chal-42',
      ),
    );
    expect(okRes.status).toBe(200);
    expect(await okRes.text()).toBe('chal-42');

    const badRes = await GET(
      new Request(
        'http://localhost/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=chal-42',
      ),
    );
    expect(badRes.status).toBe(403);
  });

  it('Meta POST verifies X-Hub-Signature-256 and forwards inbound to bus', async () => {
    const { POST } = await import('./route');
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn_1' },
                contacts: [{ wa_id: '5491122223333', profile: { name: 'Sofi' } }],
                messages: [
                  {
                    id: 'wamid.99',
                    from: '5491122223333',
                    timestamp: '1700000000',
                    type: 'text',
                    text: { body: 'Quiero info del depto' },
                  },
                ],
              },
            },
          ],
        },
      ],
    });
    const sig = `sha256=${createHmac('sha256', 'meta-secret-1').update(body).digest('hex')}`;

    const badRes = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        body,
        headers: { 'X-Hub-Signature-256': 'sha256=' + '0'.repeat(64) },
      }),
    );
    expect(badRes.status).toBe(401);

    const okRes = await POST(
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        body,
        headers: { 'X-Hub-Signature-256': sig },
      }),
    );
    expect(okRes.status).toBe(200);
    expect(publishedInbounds).toEqual([
      { userId: AGENT_USER_ID, text: 'Quiero info del depto' },
    ]);
  });

  it('Meta POST records sends that could not be delivered', async () => {
    const { POST } = await import('./route');
    const body = JSON.stringify({
      object: 'whatsapp_business_account',
      entry: [
        {
          changes: [
            {
              field: 'messages',
              value: {
                metadata: { phone_number_id: 'pn_1' },
                statuses: [
                  { id: 'wamid.5', status: 'failed', errors: [{ code: 131047 }] },
                ],
              },
            },
          ],
        },
      ],
    });
    const request = () =>
      new Request('http://localhost/api/whatsapp/webhook', {
        method: 'POST',
        body,
        headers: {
          'X-Hub-Signature-256': `sha256=${createHmac('sha256', 'meta-secret-1').update(body).digest('hex')}`,
        },
      });
    expect((await POST(request())).status).toBe(200);
    expect(recordWaDeliveryFailure).toHaveBeenCalledWith({
      phoneNumberId: 'pn_1',
      providerMessageId: 'wamid.5',
      code: 131047,
    });
    // A database hiccup must not make Meta resend the whole batch.
    recordWaDeliveryFailure.mockRejectedValueOnce(new Error('db down'));
    const errors = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect((await POST(request())).status).toBe(200);
    errors.mockRestore();
  });

  it('Evolution POST forwards QR events to wa:events:<userId>', async () => {
    const { POST } = await import('../evolution/webhook/route');
    const res = await POST(
      new Request('http://localhost/api/whatsapp/evolution/webhook', {
        method: 'POST',
        headers: { 'content-type': 'application/json', apikey: 'evo-api-key-1' },
        body: JSON.stringify({
          event: 'qrcode.updated',
          instance: 'reeltor_aaaaaaaa',
          data: { qrcode: { base64: 'data:image/png;base64,QR123' } },
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect(publishedEvents).toEqual([
      { userId: AGENT_USER_ID, event: { kind: 'qr', qr: 'data:image/png;base64,QR123' } },
    ]);
  });

  it('Telegram POST verifies secret token and forwards private message', async () => {
    const { POST } = await import('../../telegram/webhook/route');
    const badRes = await POST(
      new Request('http://localhost/api/telegram/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'wrong',
        },
        body: JSON.stringify({ update_id: 1 }),
      }),
    );
    expect(badRes.status).toBe(401);

    const okRes = await POST(
      new Request('http://localhost/api/telegram/webhook', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'X-Telegram-Bot-Api-Secret-Token': 'tg-sec-1',
        },
        body: JSON.stringify({
          update_id: 2,
          message: {
            message_id: 5,
            date: 1700000000,
            chat: { id: 777, type: 'private', first_name: 'Leo' },
            text: 'Hola por Telegram',
          },
        }),
      }),
    );
    expect(okRes.status).toBe(200);
    expect(publishedInbounds).toEqual([
      { userId: AGENT_USER_ID, text: 'Hola por Telegram' },
    ]);
  });
});
