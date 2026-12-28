import { describe, expect, it, vi } from 'vitest';
import { ConversationHandlerPolicy } from '../src/messaging/conversation-policy';
import { AGENT, ANA, BETO, setup } from './helpers/engine-harness';
import type { CommandInterceptor } from '../src/messaging/engine';

describe('agent approval', () => {
  it('releases the parked draft and never reaches an escalated buyer', async () => {
    const t = await setup({
      decide: ({ buyerJid }) =>
        buyerJid === ANA
          ? { kind: 'draft', text: 'El precio es USD 280.000' }
          : { kind: 'escalate', summary: 'x' },
    });
    await t.say(ANA, '¿precio?');
    await t.say(BETO, 'quiero negociar');
    expect(await t.storage.getMode(ANA)).toBe('reply_pending_approval');
    expect(await t.storage.getMode(BETO)).toBe('escalated');
    const before = t.sentTo(BETO).length;

    await t.say(AGENT, 'OK');

    expect(t.sentTo(ANA)).toEqual(['El precio es USD 280.000']);
    expect(t.sentTo(BETO)).toHaveLength(before);
    expect(await t.storage.getMode(BETO)).toBe('escalated');
    expect(await t.storage.getPendingDraft(ANA)).toBeNull();
  });

  it('asks which one when two drafts are waiting', async () => {
    const t = await setup({ decide: () => ({ kind: 'draft', text: 'borrador' }) });
    await t.say(ANA, 'hola');
    await t.say(BETO, 'hola');
    const notices = t.sentTo(AGENT).length;
    await t.say(AGENT, 'OK');
    expect(t.sentTo(ANA)).toEqual([]);
    expect(t.sentTo(BETO)).toEqual([]);
    expect(t.sentTo(AGENT)).toHaveLength(notices + 1);
  });

  it('keeps the draft and tells the agent when the send fails', async () => {
    const t = await setup({ decide: () => ({ kind: 'draft', text: 'borrador' }) });
    await t.say(ANA, 'hola');
    t.breakSendsTo(ANA);
    const notices = t.sentTo(AGENT).length;
    await t.say(AGENT, 'OK');
    expect(await t.storage.getPendingDraft(ANA)).toContain('borrador');
    expect(await t.storage.getMode(ANA)).toBe('reply_pending_approval');
    expect(t.sentTo(AGENT).length).toBeGreaterThan(notices);
  });

  it('hands the draft over by email when there is no personal number', async () => {
    const t = await setup({
      escalateViaWhatsApp: false,
      decide: () => ({ kind: 'draft', text: 'borrador para Ana' }),
    });
    await t.say(ANA, 'hola');
    expect(await t.storage.getMode(ANA)).toBe('escalated');
    expect(t.emails).toHaveLength(1);
    expect(t.emails[0]).toContain('borrador para Ana');
  });

  it('is required for photos in suggest mode', async () => {
    const t = await setup({
      decide: ({ text }) =>
        text === 'fotos'
          ? { kind: 'send_photos', count: 2, caption: 'La cocina', requiresApproval: true }
          : { kind: 'answer', text: 'x' },
      resolveListingPhotos: async () => [
        { url: 'https://cdn.example/1.jpg', aiEnhanced: false },
      ],
    });
    await t.say(ANA, 'fotos');
    expect(t.transport.sent.filter((m) => m.jid === ANA)).toEqual([]);
    await t.say(AGENT, 'OK');
    expect(t.transport.sent.filter((m) => m.jid === ANA)).toMatchObject([
      { kind: 'image', link: 'https://cdn.example/1.jpg' },
    ]);
  });
});

describe('a reply that cannot be sent', () => {
  it('escalates to the agent and still records the lead', async () => {
    const t = await setup();
    t.breakSendsTo(ANA);
    await t.say(ANA, '¿sigue disponible?');
    expect(await t.storage.getMode(ANA)).toBe('escalated');
    expect(t.sentTo(AGENT)).toHaveLength(1);
    expect(t.handled).toHaveBeenCalled();
  });
});

describe('several bubbles in one turn', () => {
  it('stores each one with its own id and answers once', async () => {
    const t = await setup({ debounce: { windowMs: 60_000 } });
    await t.say(ANA, 'hola');
    await t.say(ANA, '¿precio?');
    expect(t.recorded).toEqual([
      { text: 'hola', id: 'in-1' },
      { text: '¿precio?', id: 'in-2' },
    ]);
    expect(t.decide).not.toHaveBeenCalled();
    // Shutdown and settings reloads call this before closing the transport.
    await t.engine.drain();
    expect(t.decide).toHaveBeenCalledTimes(1);
    expect(t.decide.mock.calls[0]![0].text).toBe('hola\n¿precio?');
    expect(t.sentTo(ANA)).toEqual(['respuesta']);
  });

  it('honours a STOP sent as a separate bubble', async () => {
    const t = await setup({ debounce: { windowMs: 60_000 } });
    await t.say(ANA, 'hola, me interesa el depto de Recoleta');
    await t.say(ANA, 'STOP');
    expect(await t.storage.getMode(ANA)).toBe('opted_out');
    await t.engine.drain();
    expect(t.decide).not.toHaveBeenCalled();
    expect(t.sentTo(ANA)).toHaveLength(1);
  });

  it('processes every attachment and reads its caption', async () => {
    const seen: Array<string | null> = [];
    const t = await setup({
      debounce: { windowMs: 60_000 },
      processInboundMedia: async (media: { url: string | null }) => {
        seen.push(media.url);
        return { transcript: null, description: 'una foto', persisted: null };
      },
    });
    const photo = (url: string) => ({
      nonTextKind: 'image',
      media: { kind: 'image', url, mimeType: 'image/jpeg', sizeBytes: 1 },
    });
    await t.say(ANA, '[image]', photo('a'));
    await t.say(ANA, 'no me escriban más', photo('b'));
    expect(seen).toEqual(['a', 'b']);
    expect(await t.storage.getMode(ANA)).toBe('opted_out');
  });
});

describe('opt-out', () => {
  it('wins over a reply that was already being written', async () => {
    let release!: () => void;
    const thinking = new Promise<void>((resolve) => (release = resolve));
    const t = await setup();
    t.decide.mockImplementation(async () => {
      await thinking;
      return { kind: 'answer', text: 'tarde' };
    });
    const first = t.say(ANA, 'hola');
    await vi.waitFor(() => expect(t.decide).toHaveBeenCalled());
    await t.say(ANA, 'BAJA');
    release();
    await first;
    expect(t.sentTo(ANA)).not.toContain('tarde');
    expect(await t.storage.getMode(ANA)).toBe('opted_out');
  });
});

/** Provider id of the last message the agent got (FakeTransport numbering). */
async function lastAlertId(t: Awaited<ReturnType<typeof setup>>, nth = -1) {
  const spy = t.transport.sendTextTracked as unknown as ReturnType<typeof vi.spyOn>;
  const calls = spy.mock.calls
    .map((call: unknown[], i: number) => ({ jid: call[0], result: spy.mock.results[i] }))
    .filter((c: { jid: unknown }) => c.jid === AGENT);
  const receipt = (await calls.at(nth)!.result!.value) as { providerMessageId: string };
  return receipt.providerMessageId;
}

describe('a STOP that lands while something is on its way', () => {
  it('cancels the holding message of an escalation', async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const label = vi.fn(async () => {
      await slow;
      return 'label';
    });
    const t = await setup({
      decide: () => ({ kind: 'escalate' }),
      contextLabelForBuyer: label,
    });
    const turn = t.say(ANA, 'quiero negociar');
    await vi.waitFor(() => expect(label).toHaveBeenCalled());
    await t.say(ANA, 'STOP');
    const acked = t.sentTo(ANA);
    release();
    await turn;
    expect(t.sentTo(ANA)).toEqual(acked);
    expect(await t.storage.getMode(ANA)).toBe('opted_out');
    expect(await t.storage.getReplyToken(ANA)).toBeNull();
  });

  it('cancels the agent reply being translated and tells the agent', async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    const translateRelay = vi.fn(async () => {
      await slow;
      return 'translated';
    });
    const t = await setup({ decide: () => ({ kind: 'escalate' }), translateRelay });
    await t.say(ANA, 'quiero negociar');
    const relay = t.say(AGENT, 'Te llamo mañana');
    await vi.waitFor(() => expect(translateRelay).toHaveBeenCalled());
    await t.say(ANA, 'BAJA');
    release();
    await relay;
    expect(t.sentTo(ANA)).not.toContain('translated');
    expect(t.sentTo(AGENT).at(-1)).toContain('no recibir más mensajes');
  });

  it('stops a photo batch halfway', async () => {
    const t = await setup({
      decide: () => ({ kind: 'send_photos', count: 2, caption: 'Mirá' }),
      resolveListingPhotos: async () => [
        { url: 'https://cdn.example/1.jpg', aiEnhanced: false },
        { url: 'https://cdn.example/2.jpg', aiEnhanced: false },
      ],
    });
    const real = t.transport.sendImageTracked.bind(t.transport);
    vi.spyOn(t.transport, 'sendImageTracked').mockImplementation(async (...args) => {
      const receipt = await real(...args);
      await t.storage.setMode(ANA, 'opted_out');
      return receipt;
    });
    await t.say(ANA, 'fotos');
    expect(t.transport.sent.filter((m) => m.kind === 'image')).toHaveLength(1);
  });
});

describe('quoting an alert', () => {
  it('never falls back to another buyer when it cannot be placed', async () => {
    const t = await setup({ decide: () => ({ kind: 'escalate' }) });
    await t.say(ANA, 'quiero negociar');
    const before = t.sentTo(ANA);
    await t.say(AGENT, 'Dale, te espero a las 5', { quotedMessageId: 'unknown' });
    expect(t.sentTo(ANA)).toEqual(before);
    expect(await t.storage.getMode(ANA)).toBe('escalated');
    expect(t.sentTo(AGENT).at(-1)).toContain('#A3F');
  });

  it('works for an alert that went out as a template', async () => {
    const t = await setup({
      decide: () => ({ kind: 'escalate' }),
      escalationTemplate: { name: 'aviso', language: 'es' },
    });
    const real = t.transport.sendTextTracked.bind(t.transport);
    vi.spyOn(t.transport, 'sendTextTracked').mockImplementation(async (to, text) => {
      if (to === AGENT) throw Object.assign(new Error('131047'), { code: 131047 });
      return real(to, text);
    });
    Object.assign(t.transport, {
      sendTemplate: async () => ({ providerMessageId: 'wamid.tpl' }),
    });
    await t.say(ANA, 'quiero negociar');
    await t.say(BETO, 'quiero negociar');
    expect(await t.storage.resolveByMessageId('wamid.tpl')).toMatchObject({
      buyerJid: BETO,
    });
  });

  it('gives a deferred alert a key the later delivery can find', async () => {
    const enqueue = vi.fn(async () => {});
    const recordOutbound = vi.fn(async () => 'row');
    const t = await setup({
      decide: () => ({
        kind: 'escalate',
        offHoursDeferred: true,
        deferUntil: Date.now() + 1000,
      }),
      enqueueDeferredEscalation: enqueue,
      messages: {
        recordInbound: async () => true,
        recordOutbound,
        hasPriorAiOutbound: async () => true,
      },
    });
    await t.say(ANA, 'hola');
    const [job] = enqueue.mock.calls[0] as unknown as [{ alertId: string }];
    expect(job.alertId).toBeTruthy();
    expect(recordOutbound).toHaveBeenCalledWith(
      ANA,
      expect.any(String),
      'escalation_out',
      {
        alertId: job.alertId,
        coversThrough: 'in-1',
        email: { said: 'hola', note: null },
        heldUntil: expect.any(Number),
      },
    );
  });
});

describe('approving a draft', () => {
  const draft = async (options: Record<string, unknown> = {}) => {
    const t = await setup({
      decide: ({ text }) => ({ kind: 'draft', text: `borrador ${text}` }),
      ...options,
    });
    vi.spyOn(t.transport, 'sendTextTracked');
    return t;
  };

  it('sends it once and reopens the thread before the slow bookkeeping', async () => {
    let release!: () => void;
    const slow = new Promise<void>((resolve) => (release = resolve));
    let block = false;
    const onBuyerHandled = vi.fn(async () => {
      if (block) await slow;
    });
    const t = await draft({ onBuyerHandled });
    await t.say(ANA, 'uno');
    block = true;
    const first = t.say(AGENT, 'OK');
    await vi.waitFor(() => expect(t.sentTo(ANA)).toHaveLength(1));
    await vi.waitFor(async () => expect(await t.storage.getMode(ANA)).toBe('auto'));
    await t.say(AGENT, 'OK');
    expect(t.sentTo(ANA)).toEqual(['borrador uno']);
    release();
    await first;
  });

  it('sends it once when two OKs arrive together', async () => {
    const t = await draft({ jitter: { minMs: 5, maxMs: 5 } });
    await t.say(ANA, 'uno');
    await Promise.all([t.say(AGENT, 'OK'), t.say(AGENT, 'OK')]);
    expect(t.sentTo(ANA)).toEqual(['borrador uno']);
  });

  it('does not release a newer draft when an old one is quoted', async () => {
    const t = await draft();
    await t.say(ANA, 'uno');
    const old = await lastAlertId(t);
    await t.say(AGENT, 'Prefiero contestar yo');
    await t.say(ANA, 'dos');
    const current = await lastAlertId(t);
    await t.say(AGENT, 'OK', { quotedMessageId: old });
    expect(t.sentTo(ANA)).toEqual(['Prefiero contestar yo']);
    await t.say(AGENT, 'OK', { quotedMessageId: current });
    expect(t.sentTo(ANA).at(-1)).toBe('borrador dos');
  });

  it.each(['taken_over', 'paused', 'escalated'] as const)(
    'never sends the word itself to a %s thread',
    async (mode) => {
      const t = await draft();
      await t.say(ANA, 'uno');
      const proposal = await lastAlertId(t);
      await t.storage.setMode(ANA, mode);
      await t.say(AGENT, 'OK', { quotedMessageId: proposal });
      expect(t.sentTo(ANA)).toEqual([]);
    },
  );

  it('sends as many photos as were proposed, marked when AI-enhanced', async () => {
    const photo = (n: number) => ({
      url: `https://cdn.example/${n}.jpg`,
      aiEnhanced: true,
    });
    const t = await draft({
      decide: () => ({
        kind: 'send_photos',
        count: 2,
        caption: 'La cocina',
        buyerLocale: 'es',
        requiresApproval: true,
      }),
      resolveListingPhotos: async (_jid: string, count: number) =>
        [photo(1), photo(2), photo(3)].slice(0, count),
    });
    await t.say(ANA, 'fotos');
    await t.say(AGENT, 'OK');
    const images = t.transport.sent.filter((m) => m.kind === 'image');
    expect(images).toHaveLength(2);
    expect(images[0]!.text).toMatch(/^La cocina .+/);
  });

  it('makes visit times bookable only once the buyer has them', async () => {
    const slots = [{ startAt: '2026-08-08T17:00:00Z', endAt: '2026-08-08T17:30:00Z' }];
    const choices = { of: 'times' as const, listingId: 'l1', slots };
    const t = await draft({
      decide: () => ({ kind: 'draft', text: '1. Sábado 14 h', aiMeta: { choices } }),
    });
    await t.say(ANA, 'quiero visitar');
    await t.say(AGENT, 'Esta semana no puedo');
    const offers = () =>
      t.transcript.filter(
        (row) =>
          row.direction === 'out' &&
          (row.aiMeta as { choices?: unknown } | null)?.choices,
      );
    expect(offers()).toEqual([]);
    await t.say(ANA, 'quiero visitar');
    await t.say(AGENT, 'OK');
    expect(offers()).toMatchObject([{ aiMeta: { choices } }]);
  });

  it('asks about a visit only when no buyer is named, and says who waits', async () => {
    const asked: Array<{ text: string; waiting: boolean }> = [];
    const t = await draft({
      interceptCommand: async ({ text, isBuyerWaiting }: Parameters<CommandInterceptor>[0]) => {
        asked.push({ text, waiting: await isBuyerWaiting() });
        return text === '1' ? 'Anotado' : null;
      },
    });
    await t.say(AGENT, '1');
    await t.say(ANA, 'uno');
    const alert = await lastAlertId(t);
    await t.say(AGENT, '1');
    expect(asked).toEqual([
      { text: '1', waiting: false },
      { text: '1', waiting: true },
    ]);
    expect(t.sentTo(AGENT).filter((m) => m === 'Anotado')).toHaveLength(2);
    await t.say(AGENT, '1', { quotedMessageId: alert });
    expect(asked).toHaveLength(2);
  });
});

describe('a photo with a caption', () => {
  it('keeps our description apart from the buyer’s words', async () => {
    const t = await setup({
      processInboundMedia: async () => ({
        transcript: null,
        description: 'La foto muestra un edificio de baja altura con balcones.',
        persisted: null,
      }),
    });
    await t.say(ANA, '¿se parece a este?', {
      nonTextKind: 'image',
      media: { kind: 'image', url: 'a', mimeType: 'image/jpeg', sizeBytes: 1 },
    });
    expect(t.decide).toHaveBeenCalledExactlyOnceWith({
      buyerJid: ANA,
      text: '¿se parece a este?\nLa foto muestra un edificio de baja altura con balcones.',
      ownWords: '¿se parece a este?',
    });
    expect(await t.storage.getMode(ANA)).toBe('auto');
  });

  it('is judged by the buyer’s words alone', async () => {
    const policy = new ConversationHandlerPolicy({
      lookup: async () => null,
      llm: null,
    } as never);
    const text = '¿es este?\nUn cartel que dice "no me contacten más"';
    expect(
      await policy.decide({ buyerJid: ANA, text, ownWords: '¿es este?' }),
    ).toEqual({ kind: 'escalate' });
    expect(
      (await policy.decide({ buyerJid: ANA, text, ownWords: 'no me contacten más' })).kind,
    ).toBe('opt_out');
  });
});

describe('an attachment from the agent', () => {
  const parked = async (mode: 'escalated' | 'reply_pending_approval') => {
    const t = await setup({
      decide: () =>
        mode === 'escalated'
          ? { kind: 'escalate' }
          : { kind: 'draft', text: 'borrador' },
    });
    await t.say(ANA, '¿tenés el plano?');
    expect(await t.storage.getMode(ANA)).toBe(mode);
    return { ...t, before: t.sentTo(ANA).length };
  };

  it.each([
    ['image', '[image]'],
    ['document', '[document: plano [final].pdf]'],
    ['video', '[video]'],
    ['sticker', '[sticker]'],
    ['location', '[location: -34.6,-58.4]'],
  ])('is never relayed as a placeholder: %s', async (nonTextKind, text) => {
    for (const mode of ['escalated', 'reply_pending_approval'] as const) {
      const t = await parked(mode);
      const draft = await t.storage.getPendingDraft(ANA);
      await t.say(AGENT, text, { nonTextKind });
      expect(t.sentTo(ANA)).toHaveLength(t.before);
      expect(t.sentTo(AGENT).at(-1)).toContain('El archivo no se envió');
      expect(await t.storage.getMode(ANA)).toBe(mode);
      expect(await t.storage.getPendingDraft(ANA)).toBe(draft);
    }
  });

  it('sends the caption and still says the file was not sent', async () => {
    const t = await parked('escalated');
    await t.say(AGENT, 'Son 80 m2', { nonTextKind: 'image' });
    expect(t.sentTo(ANA).at(-1)).toBe('Son 80 m2');
    expect(t.sentTo(AGENT).at(-1)).toContain('El archivo no se envió');
  });
});

describe('/take, /handback, /pause and /resume', () => {
  const escalated = async (...buyers: string[]) => {
    const t = await setup({ decide: () => ({ kind: 'escalate' }) });
    for (const jid of buyers) await t.say(jid, 'consulta');
    return t;
  };

  it.each([
    ['/take', '/handback', 'taken_over'],
    ['/take', '/resume', 'taken_over'],
    ['/pause', '/resume', 'paused'],
    ['/pause', '/handback', 'paused'],
  ])('%s then %s gives the thread back to the AI', async (off, on, held) => {
    const t = await escalated(ANA);
    await t.say(AGENT, off);
    expect(await t.storage.getMode(ANA)).toBe(held);
    expect(t.sentTo(AGENT).at(-1)).toContain('La IA está apagada para +5491122223333');
    await t.say(AGENT, on);
    expect(await t.storage.getMode(ANA)).toBe('auto');
    expect(t.sentTo(AGENT).at(-1)).toContain('La IA está respondiendo');
  });

  it('keeps the code of a taken-over thread after a relay', async () => {
    const t = await escalated(ANA, BETO);
    const code = await t.storage.getReplyToken(ANA);
    await t.say(AGENT, `/take [#${code}]`);
    await t.say(AGENT, `[#${code}] Te espero a las 5`);
    expect(t.sentTo(ANA).at(-1)).toBe('Te espero a las 5');
    expect(await t.storage.getMode(ANA)).toBe('taken_over');
    // Typed by hand, the way the hints write it.
    await t.say(AGENT, `/handback #${code!.toLowerCase()}`);
    expect(await t.storage.getMode(ANA)).toBe('auto');
    expect(await t.storage.getMode(BETO)).toBe('escalated');
  });

  it('lists the threads when it cannot tell which one is meant', async () => {
    const t = await setup();
    // Taken over from the inbox: no code yet.
    await t.storage.setMode(ANA, 'taken_over');
    await t.storage.setMode(BETO, 'paused');
    await t.say(AGENT, '/handback');
    const options = t.sentTo(AGENT).at(-1)!.split('\n').slice(1);
    expect(options).toHaveLength(2);
    expect(await t.storage.getMode(ANA)).toBe('taken_over');
    expect(options[1]).toContain('+5491133334444');
    await t.say(AGENT, options[1]!.split(' — ')[0]!);
    expect(await t.storage.getMode(BETO)).toBe('auto');
    expect(await t.storage.getMode(ANA)).toBe('taken_over');
  });

  it.each(['/take', '/pause', '/handback', '/resume', '/handback [#ZZZ]'])(
    'answers %s when there is no such thread',
    async (command) => {
      const t = await setup();
      await t.say(AGENT, command);
      expect(t.sentTo(AGENT)).toHaveLength(1);
      expect(t.sentTo(AGENT)[0]).toContain('No encontré ningún chat');
    },
  );

  it('says so when the command changes nothing', async () => {
    const t = await escalated(ANA);
    const code = await t.storage.getReplyToken(ANA);
    await t.say(AGENT, `/handback [#${code}]`);
    expect(await t.storage.getMode(ANA)).toBe('escalated');
    expect(t.sentTo(AGENT).at(-1)).toContain('No cambió nada');
    expect(await t.storage.getReplyToken(ANA)).toBe(code);
  });
});
