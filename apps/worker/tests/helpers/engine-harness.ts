import { vi } from 'vitest';
import type { AlertEmail } from '../../src/messaging/formatter';
import { detectOptOut } from '@reeltor/conversation';
import { FakeTransport } from '@reeltor/messaging';
import { Engine } from '../../src/messaging/engine';
import type { PolicyDecision } from '../../src/messaging/policy';
import { InMemoryConversationStorage } from '../../src/messaging/storage';
import {
  readOpenThread,
  type TranscriptRow,
} from '../../src/messaging/unanswered';

export const ANA = '5491122223333@s.whatsapp.net';
export const BETO = '5491133334444@s.whatsapp.net';
export const OWN = '5491100000000@s.whatsapp.net';
export const AGENT = '5491199999999@s.whatsapp.net';

/** The real engine over an in-memory transport, storage and transcript. */
export async function setup(
  opts: {
    decide?: (input: { buyerJid: string; text: string }) => PolicyDecision;
    escalateViaWhatsApp?: boolean;
    [option: string]: unknown;
  } = {},
) {
  const { decide, ...rest } = opts;
  const storage = new InMemoryConversationStorage();
  const transport = new FakeTransport({ ownJid: OWN });
  await transport.connect();
  const recorded: Array<{ text: string; id: string | null }> = [];
  const transcript: Array<TranscriptRow & { jid: string; id?: string }> = [];
  const emails: string[] = [];
  let rows = 0;
  const decideSpy = vi.fn(
    async (input: { buyerJid: string; text: string }): Promise<PolicyDecision> =>
      decide?.(input) ?? { kind: 'answer', text: 'respuesta' },
  );
  const handled = vi.fn(async () => {});
  const engine = new Engine({
    transport,
    storage,
    policy: { decide: decideSpy },
    routerContext: {
      agentUserId: 'u1',
      agentPersonalJid: AGENT,
      agentWorkOwnJid: OWN,
    },
    agentLocale: 'es-AR',
    contextLabelForBuyer: async () => 'label',
    escalateViaWhatsApp: true,
    outOfBandEscalate: async ({ said, note }: AlertEmail) => {
      emails.push([said, note].filter(Boolean).join('\n'));
    },
    detectOptOut,
    followUpWindowMs: 1,
    onBuyerHandled: handled,
    messages: {
      recordInbound: async (jid: string, text: string, id: string | null) => {
        recorded.push({ text, id });
        transcript.push({
          jid,
          direction: 'in',
          waMessageId: id,
          bodyText: text,
          aiMeta: null,
          hasMedia: false,
        });
        return true;
      },
      recordOutbound: async (
        jid: string,
        text: string,
        direction: string,
        aiMeta?: unknown,
      ) => {
        const id = `out-${++rows}`;
        transcript.push({
          id,
          jid,
          direction,
          waMessageId: null,
          bodyText: text,
          aiMeta: aiMeta ?? null,
          hasMedia: false,
        });
        return id;
      },
      settleOutbound: async (id: string, providerMessageId: string) => {
        const row = transcript.find((r) => r.id === id);
        if (row) row.aiMeta = { ...(row.aiMeta as object | null), providerMessageId };
      },
      discardOutbound: async (id: string) => {
        transcript.splice(
          transcript.findIndex((r) => r.id === id),
          1,
        );
      },
      openThread: async (jid: string) =>
        readOpenThread(transcript.filter((row) => row.jid === jid)),
      hasPriorAiOutbound: async () => true,
    },
    onSideEffectError: () => {},
    ...rest,
  } as never);
  engine.attach();
  let seq = 0;
  const say = (fromJid: string, text: string, extra: object = {}) =>
    transport.emitIncoming({
      fromJid,
      fromName: 'Ana',
      text,
      timestamp: new Date(),
      providerMessageId: `in-${++seq}`,
      isGroup: false,
      isBroadcast: false,
      isFromMe: false,
      ...extra,
    } as never);
  const sentTo = (jid: string) =>
    transport.sent.filter((m) => m.jid === jid).map((m) => m.text);
  /** Sends to this person fail, everybody else still gets theirs. */
  const breakSendsTo = (jid: string) => {
    const real = transport.sendTextTracked.bind(transport);
    return vi
      .spyOn(transport, 'sendTextTracked')
      .mockImplementation(async (to, text) => {
        if (to === jid) throw new Error('provider down');
        return real(to, text);
      });
  };
  /** Let what a buyer added reach the agent. */
  const settle = async () => {
    await new Promise((resolve) => setTimeout(resolve, 10));
  };
  return {
    engine,
    transcript,
    settle,
    storage,
    transport,
    recorded,
    emails,
    decide: decideSpy,
    handled,
    say,
    sentTo,
    breakSendsTo,
  };
}
