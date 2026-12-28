import { describe, expect, it, vi } from 'vitest';
import type { PolicyDecision } from '../src/messaging/policy';
import { createThreadResumeHandler } from '../src/messaging/thread-resume';
import { AGENT, ANA, setup } from './helpers/engine-harness';

const answer = ({ text }: { text: string }): PolicyDecision => ({
  kind: 'answer',
  text: `respuesta a ${text}`,
});

/** A chat the agent took over, where the buyer wrote and nobody answered. */
async function takenOver(options: Parameters<typeof setup>[0] = {}) {
  const t = await setup({ decide: answer, ...options });
  await t.storage.setMode(ANA, 'taken_over');
  return t;
}

const data = {
  userId: 'u1',
  orgId: null,
  command: { kind: 'resume' as const, buyerJid: ANA, conversationId: 'c1' },
};

function handlerFor(
  t: Awaited<ReturnType<typeof setup>>,
  over: Partial<Parameters<typeof createThreadResumeHandler>[0]> = {},
) {
  return createThreadResumeHandler({
    getEngine: () => t.engine,
    getTransport: () => t.transport,
    messages: {
      loadOutboundConversation: async () => ({
        conversationId: 'c1',
        userId: 'u1',
        orgId: null,
        buyerJid: ANA,
      }),
    },
    hasServiceAccess: async () => true,
    ...over,
  });
}

describe('a chat given back to the AI from the inbox', () => {
  it('answers what the buyer wrote meanwhile, once', async () => {
    const t = await takenOver();
    await t.say(ANA, '¿tiene cochera?');
    await t.say(ANA, '¿y balcón?');
    await t.storage.setMode(ANA, 'auto');
    const resume = handlerFor(t);
    await resume(data);
    // The queue may deliver the same job twice.
    await resume(data);
    expect(t.sentTo(ANA)).toEqual(['respuesta a ¿tiene cochera?\n¿y balcón?']);
  });

  it('says nothing when the agent already answered', async () => {
    const t = await takenOver();
    await t.say(ANA, '¿tiene cochera?');
    t.transcript.push({
      jid: ANA,
      direction: 'out',
      waMessageId: null,
      bodyText: 'Sí, una',
      aiMeta: { source: 'manual_agent' },
      hasMedia: false,
    });
    await t.storage.setMode(ANA, 'auto');
    await handlerFor(t)(data);
    expect(t.sentTo(ANA)).toEqual([]);
    expect(t.decide).not.toHaveBeenCalled();
  });

  it.each(['opted_out', 'taken_over', 'paused', 'escalated'] as const)(
    'stays quiet when the chat is %s by the time the worker gets to it',
    async (mode) => {
      const t = await takenOver();
      await t.say(ANA, '¿tiene cochera?');
      await t.storage.setMode(ANA, mode);
      await handlerFor(t)(data);
      expect(t.sentTo(ANA)).toEqual([]);
      expect(t.decide).not.toHaveBeenCalled();
    },
  );

  it('answers once when the agent also sends /handback', async () => {
    for (const inboxFirst of [true, false]) {
      const t = await takenOver();
      await t.say(ANA, '¿tiene cochera?');
      const resume = handlerFor(t);
      const command = () => t.say(AGENT, '/handback');
      const inbox = async () => {
        await t.storage.setMode(ANA, 'auto');
        await resume(data);
      };
      await Promise.all(inboxFirst ? [inbox(), command()] : [command(), inbox()]);
      expect(t.sentTo(ANA)).toEqual(['respuesta a ¿tiene cochera?']);
    }
  });

  it('does not lose older messages when the buyer writes before the signal', async () => {
    const t = await takenOver();
    await t.say(ANA, '¿tiene cochera?');
    await t.storage.setMode(ANA, 'auto');
    await t.say(ANA, '¿y balcón?');
    await handlerFor(t)(data);
    expect(t.sentTo(ANA)).toEqual(['respuesta a ¿tiene cochera?\n¿y balcón?']);
    // Only what was left behind: later turns stand on their own.
    await t.say(ANA, '¿y parrilla?');
    expect(t.sentTo(ANA).at(-1)).toBe('respuesta a ¿y parrilla?');
  });

  it('waits in the queue while the channel is down, then answers', async () => {
    const t = await takenOver();
    await t.say(ANA, '¿tiene cochera?');
    await t.storage.setMode(ANA, 'auto');
    let live = false;
    const resume = handlerFor(t, {
      getTransport: () => (live ? t.transport : null),
    });
    await expect(resume(data)).rejects.toThrow('not connected');
    expect(t.decide).not.toHaveBeenCalled();
    live = true;
    await resume(data);
    expect(t.sentTo(ANA)).toEqual(['respuesta a ¿tiene cochera?']);
  });

  it('is retried when the lookup fails, without blocking the messages', async () => {
    const t = await takenOver();
    await t.say(ANA, '¿tiene cochera?');
    await t.storage.setMode(ANA, 'auto');
    vi.spyOn(t.storage, 'getMode').mockRejectedValueOnce(new Error('db down'));
    const resume = handlerFor(t);
    await expect(resume(data)).rejects.toThrow('db down');
    await resume(data);
    expect(t.sentTo(ANA)).toEqual(['respuesta a ¿tiene cochera?']);
  });

  it('does no paid work for a lapsed plan or a chat that is gone', async () => {
    const t = await takenOver();
    await t.say(ANA, '¿tiene cochera?');
    await t.storage.setMode(ANA, 'auto');
    await handlerFor(t, { hasServiceAccess: async () => false })(data);
    await handlerFor(t, {
      messages: { loadOutboundConversation: async () => null },
    })(data);
    expect(t.decide).not.toHaveBeenCalled();
  });

  it('finishes the answer before a shutdown', async () => {
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    const t = await takenOver({
      policy: {
        decide: async () => {
          await held;
          return { kind: 'answer', text: 'listo' };
        },
      },
    });
    await t.say(ANA, '¿tiene cochera?');
    await t.storage.setMode(ANA, 'auto');
    void handlerFor(t)(data);
    await t.settle();
    let drained = false;
    const drain = t.engine.drain().then(() => (drained = true));
    await t.settle();
    expect(drained).toBe(false);
    release();
    await drain;
    expect(t.sentTo(ANA)).toEqual(['listo']);
  });
});
