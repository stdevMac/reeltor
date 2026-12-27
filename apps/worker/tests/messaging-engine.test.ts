import { describe, expect, it, vi } from 'vitest';
import { detectOptOut } from '@reeltor/conversation';
import { FakeTransport } from '@reeltor/messaging';
import { Engine } from '../src/messaging/engine';
import { parseAgentReply } from '../src/messaging/parser';
import { isApprovalReply } from '../src/messaging/reply-token';
import { InMemoryConversationStorage } from '../src/messaging/storage';

const BUYER = '5491122223333@s.whatsapp.net';
const OWN = '5491100000000@s.whatsapp.net';

describe('buyer opt-out', () => {
  it('is persisted even when the acknowledgement cannot be sent', async () => {
    const storage = new InMemoryConversationStorage();
    const transport = new FakeTransport({ ownJid: OWN });
    await transport.connect();
    vi.spyOn(transport, 'sendText').mockRejectedValue(new Error('outside window'));
    const errors: unknown[] = [];
    const engine = new Engine({
      transport,
      storage,
      policy: { decide: async () => ({ kind: 'escalate', summary: 'x' }) },
      routerContext: {
        agentUserId: 'u1',
        agentPersonalJid: '5491199999999@s.whatsapp.net',
        agentWorkOwnJid: OWN,
      },
      agentLocale: 'es-AR',
      contextLabelForBuyer: async () => 'label',
      detectOptOut,
      onSideEffectError: (err: unknown) => errors.push(err),
    } as never);
    engine.attach();
    await transport.emitIncoming({
      fromJid: BUYER,
      fromName: 'Ana',
      text: 'BAJA',
      timestamp: new Date(),
      providerMessageId: 'm1',
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
    } as never);
    expect(await storage.getMode(BUYER)).toBe('opted_out');
    expect(errors).toHaveLength(1);
  });
});

describe('agent commands typed with accents', () => {
  it('matches the same command with and without them', () => {
    expect(parseAgentReply('Pausá la IA')).toEqual({ kind: 'pause' });
    expect(parseAgentReply('pausa la ia')).toEqual({ kind: 'pause' });
  });
  it('accepts a Portuguese approval of a parked draft', () => {
    expect(isApprovalReply('Sim!')).toBe(true);
    expect(isApprovalReply('perfeito')).toBe(true);
    expect(isApprovalReply('sim, mas mude o preço')).toBe(false);
  });
});
