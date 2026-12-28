import { describe, expect, it, vi } from 'vitest';
import { detectLocale } from '@reeltor/conversation';
import { composeHeldAlert } from '../src/messaging/agent-alerts';
import type { PolicyDecision } from '../src/messaging/policy';
import { readOpenThread } from '../src/messaging/unanswered';
import { AGENT, ANA, BETO, setup } from './helpers/engine-harness';

const escalateOn =
  (...questions: string[]) =>
  ({ text }: { text: string }): PolicyDecision =>
    questions.some((q) => text.includes(q))
      ? { kind: 'escalate' }
      : { kind: 'answer', text: `respuesta a ${text}` };

describe('a new question right after the last one was answered', () => {
  it('reaches the agent too', async () => {
    const t = await setup({ decide: () => ({ kind: 'escalate' }) });
    await t.say(ANA, '¿aceptan mascotas?');
    await t.say(AGENT, 'Sí, claro que aceptan');
    const before = t.sentTo(AGENT).length;
    await t.say(ANA, '¿puedo ir mañana a las 5?');
    const alerts = t.sentTo(AGENT).slice(before);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('¿puedo ir mañana a las 5?');
    const code = await t.storage.getReplyToken(ANA);
    expect(alerts[0]).toContain(`[#${code}]`);
  });
});

describe('what a buyer adds while the agent has the question', () => {
  it('reaches the agent in one message and is answered after an OK', async () => {
    const t = await setup({
      decide: ({ text }) =>
        text === 'uno'
          ? { kind: 'draft', text: 'borrador uno' }
          : { kind: 'answer', text: `respuesta a ${text}` },
      followUpWindowMs: 20,
    });
    await t.say(ANA, 'uno');
    const before = t.sentTo(AGENT).length;
    await t.say(ANA, '¿tiene cochera?');
    await t.say(ANA, '¿y balcón?');
    await new Promise((resolve) => setTimeout(resolve, 40));
    const added = t.sentTo(AGENT).slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]).toContain('¿tiene cochera?');
    expect(added[0]).toContain('¿y balcón?');
    expect(added[0]).toContain('+5491122223333');

    await t.say(AGENT, 'OK');
    expect(t.sentTo(ANA)).toEqual([
      'borrador uno',
      'respuesta a ¿tiene cochera?\n¿y balcón?',
    ]);
    // Answered once, whatever happens next.
    await t.say(AGENT, `/take [#${await t.storage.getReplyToken(ANA)}]`);
    await t.storage.setMode(ANA, 'taken_over');
    await t.say(AGENT, '/handback');
    expect(t.sentTo(ANA)).toHaveLength(2);
  });

  it('is not lost when the buyer writes again before the OK is settled', async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    let block = false;
    const t = await setup({
      decide: ({ text }) =>
        text === 'uno'
          ? { kind: 'draft', text: 'borrador' }
          : { kind: 'answer', text: `respuesta a ${text}` },
      onBuyerHandled: async ({ text }: { text: string }) => {
        if (block && text === 'borrador') await slow;
      },
    });
    await t.say(ANA, 'uno');
    await t.say(ANA, '¿tiene cochera?');
    block = true;
    const ok = t.say(AGENT, 'OK');
    await vi.waitFor(async () =>
      expect(await t.storage.getMode(ANA)).toBe('auto'),
    );
    await t.say(ANA, '¿y balcón?');
    release();
    await ok;
    expect(t.sentTo(ANA)).toEqual([
      'borrador',
      'respuesta a ¿y balcón?',
      'respuesta a ¿tiene cochera?',
    ]);
  });

  it('does not repeat a message whose own turn is still to come', async () => {
    const t = await setup({
      decide: ({ text }) =>
        text === 'uno'
          ? { kind: 'escalate' }
          : { kind: 'answer', text: `respuesta a ${text}` },
      debounce: { windowMs: 20 },
    });
    await t.say(ANA, 'uno');
    await vi.waitFor(async () =>
      expect(await t.storage.getMode(ANA)).toBe('escalated'),
    );
    await t.storage.setMode(ANA, 'auto');
    await t.say(ANA, '¿tiene cochera?');
    await t.storage.setMode(ANA, 'paused');
    await t.say(AGENT, '/resume');
    await t.engine.drain();
    expect(t.sentTo(ANA).filter((m) => m.includes('cochera'))).toHaveLength(1);
  });

  it('is settled by an answer the agent wrote after reading it', async () => {
    const t = await setup({ decide: escalateOn('mascotas', 'cochera') });
    await t.say(ANA, '¿aceptan mascotas?');
    await t.say(ANA, '¿tiene cochera?');
    await t.settle();
    const before = t.sentTo(AGENT).length;
    await t.say(AGENT, 'Sí a las dos');
    await t.settle();
    expect(t.sentTo(ANA).at(-1)).toBe('Sí a las dos');
    expect(await t.storage.getMode(ANA)).toBe('auto');
    expect(t.sentTo(AGENT)).toHaveLength(before);
  });

  it('is asked, once, when the agent answered without having seen it', async () => {
    const t = await setup({
      decide: escalateOn('mascotas', 'cochera'),
      followUpWindowMs: 20,
    });
    await t.say(ANA, '¿aceptan mascotas?');
    await t.say(ANA, '¿tiene cochera?');
    await t.say(AGENT, 'Sí, sin problema');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(await t.storage.getMode(ANA)).toBe('escalated');
    const asked = t.sentTo(AGENT).filter((m) => m.includes('¿tiene cochera?'));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toContain('preguntó');
    expect(asked[0]).not.toContain('mascotas');
    // No second "I'm passing this on" on top of the agent's own words.
    expect(t.sentTo(ANA).at(-1)).toBe('Sí, sin problema');
  });

  it('includes what arrived while the alert was being written', async () => {
    let release!: () => void;
    const thinking = new Promise<void>((resolve) => (release = resolve));
    const t = await setup();
    t.decide.mockImplementationOnce(async () => {
      await thinking;
      return { kind: 'escalate' };
    });
    const first = t.say(ANA, '¿aceptan mascotas?');
    await vi.waitFor(() => expect(t.decide).toHaveBeenCalled());
    const second = t.say(ANA, '¿tiene cochera?');
    release();
    await Promise.all([first, second]);
    await t.settle();
    expect(t.sentTo(AGENT).at(-1)).toContain('¿tiene cochera?');
  });

  it('costs one email per question, not one per message', async () => {
    const t = await setup({
      decide: () => ({ kind: 'escalate' }),
      escalateViaWhatsApp: false,
    });
    await t.say(ANA, 'uno');
    for (const text of ['dos', 'tres', 'cuatro']) {
      await t.say(ANA, text);
      await t.settle();
    }
    expect(t.emails).toHaveLength(2);
    expect(t.emails[1]).toContain('dos');
  });

  it('waits for business hours together with the alert', async () => {
    const enqueue = vi.fn(async (_job: unknown, _until: number) => {});
    const deferUntil = Date.now() + 60_000;
    const t = await setup({
      decide: () => ({ kind: 'escalate', offHoursDeferred: true, deferUntil }),
      enqueueDeferredEscalation: enqueue,
    });
    await t.say(ANA, 'uno');
    await t.say(ANA, 'dos');
    await t.settle();
    expect(t.sentTo(AGENT)).toEqual([]);
    // One alert per buyer: its delivery adds what came in since.
    expect(enqueue).toHaveBeenCalledTimes(1);
  });

  it('can be quoted to approve the draft it mentions', async () => {
    const t = await setup({
      decide: () => ({ kind: 'draft', text: 'borrador' }),
    });
    const sent = vi.spyOn(t.transport, 'sendTextTracked');
    await t.say(ANA, 'uno');
    await t.say(ANA, '¿y expensas?');
    await t.settle();
    const receipt = (await sent.mock.results.at(-1)!.value) as {
      providerMessageId: string;
    };
    await t.say(AGENT, 'OK', { quotedMessageId: receipt.providerMessageId });
    expect(t.sentTo(ANA)).toEqual(['borrador']);
  });

  it('is on its way before a shutdown finishes', async () => {
    const t = await setup({
      decide: () => ({ kind: 'escalate' }),
      followUpWindowMs: 60_000,
    });
    await t.say(ANA, 'uno');
    await t.say(ANA, 'dos');
    await t.engine.drain();
    expect(t.sentTo(AGENT).at(-1)).toContain('dos');
  });
});

describe('approving in the agent’s own words', () => {
  const parked = async () => {
    const t = await setup({
      decide: () => ({ kind: 'draft', text: 'borrador' }),
    });
    await t.say(ANA, 'uno');
    return t;
  };

  it.each([
    '👍🏽', '👍🏿👍🏿', 'ok 👍', 'Ok gracias', 'OK, send it', 'Dale, mandalo!',
    'Sí, enviáselo por favor', 'Perfecto 🙏🏼', '✔️', 'Yes please', 'looks good, thanks',
    'pode enviar', 'Sim, obrigada!', 'mandáselo', 'ok ok', 'Great, send it 😊',
  ])('%s sends the draft', async (text) => {
    const t = await parked();
    await t.say(AGENT, text);
    expect(t.sentTo(ANA)).toEqual(['borrador']);
  });

  it.each([
    'Sí, pero a las 6', 'ok, te llamo mañana', 'Gracias', 'no', 'Dale, nos vemos el lunes',
    'yes, 3 bedrooms',
  ])('%s is a reply of its own', async (text) => {
    const t = await parked();
    await t.say(AGENT, text);
    expect(t.sentTo(ANA)).toEqual([text]);
  });

  it('passes on the same words when no draft is parked', async () => {
    const t = await setup({ decide: () => ({ kind: 'escalate' }) });
    await t.say(ANA, '¿te sirve el lunes?');
    await t.say(AGENT, 'Perfecto, gracias');
    expect(t.sentTo(ANA).at(-1)).toBe('Perfecto, gracias');
  });
});

describe('an agent message that names no buyer', () => {
  const both = async (options: Record<string, unknown> = {}) => {
    const t = await setup({ decide: () => ({ kind: 'escalate' }), ...options });
    await t.say(ANA, '¿puedo ir hoy?');
    await t.say(BETO, '¿aceptan mascotas?');
    return t;
  };

  it('is never given to the other buyer as the rest of an answer', async () => {
    const t = await both();
    const code = await t.storage.getReplyToken(ANA);
    await t.say(AGENT, `[#${code}] Yes`);
    const before = t.sentTo(BETO);
    await t.say(AGENT, 'Mi número es 555, vení a las 5');
    expect(t.sentTo(BETO)).toEqual(before);
    expect(await t.storage.getMode(BETO)).toBe('escalated');
    const question = t.sentTo(AGENT).at(-1)!;
    expect(question).toContain('+5491122223333');
    expect(question).toContain('+5491133334444');

    // The codes it offers work, also for the buyer already back with the AI.
    const forAna = await t.storage.getReplyToken(ANA);
    await t.say(AGENT, `[#${forAna}] Mi número es 555`);
    await t.say(AGENT, `[#${forAna}] Vení a las 5`);
    expect(t.sentTo(ANA).slice(-2)).toEqual(['Mi número es 555', 'Vení a las 5']);
  });

  it('goes to the only one waiting again after a few minutes', async () => {
    let now = Date.now();
    const t = await both({ clock: () => new Date(now) });
    await t.say(AGENT, `[#${await t.storage.getReplyToken(ANA)}] Yes`);
    now += 6 * 60_000;
    await t.say(AGENT, 'Sí, aceptan');
    expect(t.sentTo(BETO).at(-1)).toBe('Sí, aceptan');
  });

  it('is confirmed with the name of who got it when several are around', async () => {
    const t = await setup({
      decide: ({ buyerJid }) =>
        buyerJid === ANA
          ? { kind: 'draft', text: 'borrador' }
          : { kind: 'escalate' },
    });
    await t.say(ANA, 'uno');
    await t.say(BETO, 'dos');
    await t.say(AGENT, 'OK');
    expect(t.sentTo(ANA)).toEqual(['borrador']);
    expect(t.sentTo(AGENT).at(-1)).toContain('Listo, para +5491122223333');
  });

  it('needs no confirmation with a single buyer', async () => {
    const t = await setup({ decide: () => ({ kind: 'escalate' }) });
    await t.say(ANA, 'uno');
    const before = t.sentTo(AGENT).length;
    await t.say(AGENT, 'Sí');
    expect(t.sentTo(AGENT)).toHaveLength(before);
  });
});

describe('an unexpected error', () => {
  it('is told to the agent instead of leaving a buyer in silence', async () => {
    const t = await setup({
      billing: {
        balance: async () => {
          throw new Error('db down');
        },
        spend: async () => {},
      },
    });
    await t.say(ANA, 'hola');
    expect(t.sentTo(ANA)).toEqual([]);
    expect(t.sentTo(AGENT)).toHaveLength(1);
    expect(t.sentTo(AGENT)[0]).toContain('+5491122223333');
  });
});

describe('fixed texts', () => {
  it('follow the conversation, not the language of the agent', async () => {
    const t = await setup({
      decide: () => ({ kind: 'escalate' }),
      detectLocale: (text: string, prior?: 'es' | 'en' | 'pt') =>
        detectLocale(text, { priorLocale: prior ?? 'es' }),
      storedLocale: async () => 'en',
    });
    await t.say(ANA, '[image]', { nonTextKind: 'image' });
    await t.say(ANA, 'STOP');
    expect(t.sentTo(ANA)).toEqual([
      expect.stringMatching(/shortly|soon|passing/i),
      expect.stringMatching(/won.t|no longer|not/i),
    ]);
  });
});

describe('an alert held for business hours', () => {
  const deferred = (deferUntil: number) => ({
    decide: () => ({
      kind: 'escalate' as const,
      offHoursDeferred: true,
      deferUntil,
    }),
    enqueueDeferredEscalation: vi.fn(async () => {}),
  });

  it('starts the reminder clock when it is due, not when it was written', async () => {
    const deferUntil = Date.now() + 10 * 3_600_000;
    const t = await setup(deferred(deferUntil));
    const stamp = vi.spyOn(t.storage, 'setLastEscalatedAt');
    await t.say(ANA, 'uno');
    expect(stamp).toHaveBeenCalledExactlyOnceWith(ANA, new Date(deferUntil));
  });

  it('is in that notice even if the agent saw the question before a handback', async () => {
    let hold = false;
    const t = await setup({
      decide: () => ({
        kind: 'escalate',
        ...(hold ? { offHoursDeferred: true, deferUntil: Date.now() + 20 } : {}),
      }),
      enqueueDeferredEscalation: vi.fn(async () => {}),
    });
    await t.say(ANA, '¿aceptan mascotas?');
    await t.storage.setMode(ANA, 'taken_over');
    await t.say(ANA, '¿tiene cochera?');
    await t.settle();
    expect(t.sentTo(AGENT).at(-1)).toContain('¿tiene cochera?');
    hold = true;
    await t.storage.setMode(ANA, 'auto');
    await t.engine.resumeThread(ANA);
    await new Promise((resolve) => setTimeout(resolve, 40));
    await t.say(ANA, '¿y expensas?');
    await t.settle();
    expect(t.sentTo(AGENT).at(-1)).toContain('¿tiene cochera?');
    expect(t.sentTo(AGENT).at(-1)).toContain('¿y expensas?');
  });

  it('is replaced by the next notice when it is overdue', async () => {
    const t = await setup(deferred(Date.now() + 20));
    await t.say(ANA, '¿aceptan mascotas?');
    await new Promise((resolve) => setTimeout(resolve, 40));
    await t.say(ANA, '¿y expensas?');
    await t.settle();
    const [notice, ...others] = t.sentTo(AGENT);
    expect(others).toEqual([]);
    expect(notice).toContain('¿aceptan mascotas?');
    expect(notice).toContain('¿y expensas?');
    const row = t.transcript.find((r) => r.direction === 'escalation_out')!;
    const { alertId } = row.aiMeta as { alertId: string };
    expect(
      composeHeldAlert(
        { userId: 'u1', summary: 'x', alertId },
        'escalated',
        readOpenThread(t.transcript),
      ),
    ).toBeNull();
  });
});
