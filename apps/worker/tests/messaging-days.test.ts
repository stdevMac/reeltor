import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { composeHeldAlert, type AgentAlert } from '../src/messaging/agent-alerts';
import type { PolicyDecision } from '../src/messaging/policy';
import { readOpenThread } from '../src/messaging/unanswered';
import { AGENT, ANA, setup } from './helpers/engine-harness';

/**
 * Whole days in one thread, with the clock running: what the buyer sends, what
 * the agent does and when, and exactly what each of them receives.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const OPENS = 9;
const CLOSES = 18;

/** How the AI behaves that day. */
const MODELS = {
  /** Knows about the garage, unsure about anything else. */
  healthy: (text: string): PolicyDecision =>
    /cochera|gracias|ok/i.test(text)
      ? { kind: 'answer', text: `IA: ${text}` }
      : { kind: 'escalate' },
  down: (): PolicyDecision => ({ kind: 'escalate' }),
  none: (): PolicyDecision => ({
    kind: 'answer',
    text: 'IA: ficha',
    aiMeta: { model: 'no_model_fallback' },
  }),
  suggest: (text: string): PolicyDecision => ({
    kind: 'draft',
    text: `IA: ${text}`,
  }),
};
type Model = keyof typeof MODELS;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-03-02T10:00:00Z'));
});
afterEach(() => {
  vi.useRealTimers();
});

async function day(model: Model, { hours = false } = {}) {
  const held: Array<{ alert: AgentAlert; at: number }> = [];
  const open = (at: Date) =>
    at.getUTCHours() >= OPENS && at.getUTCHours() < CLOSES;
  const nextOpening = () => {
    const at = new Date();
    if (at.getUTCHours() >= CLOSES) at.setUTCDate(at.getUTCDate() + 1);
    return at.setUTCHours(OPENS, 0, 0, 0);
  };
  const t = await setup({
    followUpWindowMs: 15_000,
    decide: ({ text }) => {
      const decision = MODELS[model](text);
      return decision.kind === 'escalate' && hours && !open(new Date())
        ? { ...decision, offHoursDeferred: true, deferUntil: nextOpening() }
        : decision;
    },
    enqueueDeferredEscalation: async (alert: AgentAlert, at: number) => {
      held.push({ alert, at });
    },
  });

  /** What `deliverIfStillOpen` does against the database. */
  const deliver = async (alert: AgentAlert) => {
    const row = t.transcript.find(
      (r) => (r.aiMeta as { alertId?: string } | null)?.alertId === alert.alertId,
    )!;
    const now = composeHeldAlert(
      alert,
      await t.storage.getMode(ANA),
      readOpenThread(t.transcript),
    );
    if (!now) return;
    await t.transport.sendText(AGENT, now.summary);
    delete (row.aiMeta as { heldUntil?: number }).heldUntil;
    if (now.additions.length > 0) {
      t.transcript.push({
        jid: ANA,
        direction: 'escalation_out',
        waMessageId: null,
        bodyText: 'additions',
        aiMeta: { forwardedThrough: now.additions.at(-1)!.providerMessageId },
        hasMedia: false,
      });
    }
  };

  const wait = async (ms: number) => {
    const until = Date.now() + ms;
    for (;;) {
      const due = held
        .filter((job) => job.at <= until)
        .sort((a, b) => a.at - b.at)[0];
      if (!due) break;
      held.splice(held.indexOf(due), 1);
      await vi.advanceTimersByTimeAsync(Math.max(0, due.at - Date.now()));
      await deliver(due.alert);
    }
    await vi.advanceTimersByTimeAsync(until - Date.now());
  };

  const code = async () => `[#${await t.storage.getReplyToken(ANA)}]`;
  return {
    ...t,
    wait,
    addOut: (bodyText: string, aiMeta: object, waMessageId: string | null = null) =>
      t.transcript.push({
        jid: ANA,
        direction: 'out',
        waMessageId,
        bodyText,
        aiMeta,
        hasMedia: false,
      }),
    buyer: (text: string) => t.say(ANA, text),
    photo: (name: string) =>
      t.say(ANA, `[document: ${name}]`, { nonTextKind: 'document' }),
    agent: (text: string) => t.say(AGENT, text),
    agentTo: async (text: string) => t.say(AGENT, `${await code()} ${text}`),
    command: async (slash: string) => t.say(AGENT, `${slash} ${await code()}`),
    /** The agent answers in the web inbox, which also takes the chat over. */
    inboxReply: async (text: string) => {
      t.transcript.push({
        jid: ANA,
        direction: 'out',
        waMessageId: null,
        bodyText: text,
        aiMeta: { source: 'manual_agent' },
        hasMedia: false,
      });
      const mode = await t.storage.getMode(ANA);
      if (mode === 'auto' || mode === 'escalated') {
        await t.storage.setMode(ANA, 'taken_over');
      }
    },
    inboxHandback: async () => {
      await t.storage.setMode(ANA, 'auto');
      await t.engine.resumeThread(ANA);
    },
  };
}
type Day = Awaited<ReturnType<typeof day>>;

const HOLDING = 'Perfecto, le estoy pasando esto a . Te contacta en breve.';
const GOODBYE = 'Entendido, no te vamos a escribir más. ¡Gracias!';

/** "preguntó: uno | dos" instead of the whole notice. */
function brief(text: string): string {
  const verb = [
    'preguntó',
    'agregó',
    'escribió, y la IA está apagada',
    'OK para enviar',
  ].find((v) => text.includes(v));
  const quoted = [...text.matchAll(/^> ?"?(.*?)"?$/gm)].map((m) => m[1]);
  return `${verb ?? text.split('\n')[0]}: ${quoted.join(' | ')}`;
}

describe.each(['healthy', 'down', 'none'] as const)('model: %s', (model) => {
  it('thanks and a photo while waiting, then the agent answers everything', async () => {
    const t = await day(model === 'none' ? 'down' : model);
    await t.buyer('¿aceptan mascotas?');
    await t.buyer('ok gracias');
    await t.wait(MINUTE);
    await t.photo('perro.pdf');
    await t.wait(MINUTE);
    if (model === 'none') t.decide.mockImplementation(async () => MODELS.none());
    await t.agent('Sí, y qué lindo perro');
    await t.wait(HOUR);
    await t.buyer('Gracias!');
    await t.wait(HOUR);
    expect(t.sentTo(ANA)).toEqual([HOLDING, 'Sí, y qué lindo perro']);
    expect(t.sentTo(AGENT)).toHaveLength(2);
    expect(brief(t.sentTo(AGENT)[0]!)).toBe('preguntó: ¿aceptan mascotas?');
    expect(t.sentTo(AGENT)[1]).toContain('agregó');
    expect(t.sentTo(AGENT).join()).not.toContain('gracias');
    expect(await t.storage.getMode(ANA)).toBe('auto');
  });

  it('a second question the agent had not seen when answering', async () => {
    const t = await day(model === 'none' ? 'down' : model);
    await t.buyer('¿aceptan mascotas?');
    await t.wait(MINUTE);
    if (model === 'none') t.decide.mockImplementation(async () => MODELS.none());
    await t.buyer('¿tiene cochera?');
    await t.wait(5_000);
    await t.agent('Sí, aceptan');
    await t.wait(HOUR);
    const known = model === 'healthy';
    expect(t.sentTo(ANA)).toEqual([
      HOLDING,
      'Sí, aceptan',
      ...(known ? ['IA: ¿tiene cochera?'] : []),
    ]);
    expect(t.sentTo(AGENT).map(brief)).toEqual([
      'preguntó: ¿aceptan mascotas?',
      ...(known ? [] : ['preguntó: ¿tiene cochera?']),
    ]);
  });
});

describe('a chat the agent took over', () => {
  it('spends its notice on a question, not on thanks', async () => {
    const t = await day('healthy');
    await t.buyer('¿aceptan mascotas?');
    await t.command('/take');
    const before = t.sentTo(AGENT).length;
    await t.buyer('ok gracias');
    await t.wait(HOUR);
    expect(t.sentTo(AGENT)).toHaveLength(before);
    await t.buyer('ah, ¿y expensas?');
    await t.wait(MINUTE);
    await t.buyer('¿y balcón?');
    await t.wait(MINUTE);
    expect(t.sentTo(AGENT).slice(before).map(brief)).toEqual([
      'escribió, y la IA está apagada: ah, ¿y expensas?',
    ]);
    // The answer was about the first; the other one was never passed on.
    await t.agentTo('Son 50 mil');
    expect(t.sentTo(AGENT).slice(before + 1).map(brief)).toEqual([
      'escribió, y la IA está apagada: ¿y balcón?',
    ]);
    expect(t.sentTo(ANA)).toEqual([HOLDING, 'Son 50 mil']);
  });

  it('counts "dale" as an answer when we asked something', async () => {
    const t = await day('healthy');
    await t.buyer('¿puedo ir?');
    await t.command('/take');
    await t.inboxReply('¿Te sirve a las 5?');
    const before = t.sentTo(AGENT).length;
    await t.buyer('dale');
    await t.wait(MINUTE);
    expect(t.sentTo(AGENT).slice(before)).toHaveLength(1);
  });
});

describe('a yes', () => {
  const words = ['Claro', 'Claro!', 'Sure!', 'Bueno', 'Por favor', 'Certo', 'Pode', 'Sí', 'Dale'];
  const thanks = ['gracias', 'Thanks!', 'Obrigada 🙏', '😊'];

  /** What the agent hears of the buyer's next words; the AI cannot answer. */
  const heard = async (before: (t: Day) => unknown, words: string) => {
    const t = await day('down');
    await before(t);
    await t.wait(MINUTE);
    const count = t.sentTo(AGENT).length;
    await t.buyer(words);
    await t.wait(HOUR);
    return t.sentTo(AGENT).slice(count).length;
  };
  const ai = (text: string) => (t: Day) => t.addOut(text, { source: 'ai_assist' });
  const phone = (text: string) => async (t: Day) => {
    await t.buyer('¿puedo ir?');
    await t.agent(text);
  };

  it.each(words)('"%s" is an answer after a question or a person', async (yes) => {
    expect(await heard(ai('¿Querés coordinar una visita?'), yes)).toBe(1);
    expect(await heard(phone('¿Te sirve mañana a las 5?'), yes)).toBe(1);
    expect(await heard(phone('Te sirve mañana a las 5'), yes)).toBe(1);
    expect(await heard(ai('La cochera es cubierta.'), yes)).toBe(0);
    // A second message of ours does not take the question back.
    const twice = (t: Day) => {
      ai('¿Querés coordinar una visita?')(t);
      ai('Hay lugar el jueves.')(t);
    };
    expect(await heard(twice, yes)).toBe(1);
  });

  it.each(thanks)('"%s" is courtesy after anything', async (text) => {
    expect(await heard(ai('¿Querés coordinar una visita?'), text)).toBe(0);
    expect(await heard(phone('¿Te sirve mañana a las 5?'), text)).toBe(0);
    expect(await heard(phone('Te sirve mañana a las 5'), text)).toBe(0);
  });

  it('is a thumbs up after a question, and a nod after a statement', async () => {
    expect(await heard(ai('¿Querés coordinar una visita?'), '👍')).toBe(1);
    expect(await heard(phone('Te espero a las 5'), '👍')).toBe(0);
  });

  it('sends a parked draft when it comes from the agent, and thanks do not', async () => {
    for (const yes of ['Claro', 'Sure!', 'Pode', 'Bueno, gracias']) {
      const t = await day('suggest');
      await t.buyer('¿aceptan mascotas?');
      await t.agent(yes);
      expect(t.sentTo(ANA)).toEqual(['IA: ¿aceptan mascotas?']);
    }
    const t = await day('suggest');
    await t.buyer('¿aceptan mascotas?');
    await t.agent('Gracias, saludos');
    expect(t.sentTo(ANA)).toEqual(['Gracias, saludos']);
  });
});

describe('a question held for the morning', () => {
  const night = async (model: Model = 'down') => {
    const t = await day(model, { hours: true });
    await t.wait(13 * HOUR); // 23:00
    await t.buyer('¿aceptan mascotas?');
    await t.wait(10 * MINUTE);
    await t.buyer('¿y expensas?');
    await t.wait(10 * MINUTE);
    await t.buyer('ok gracias');
    await t.wait(HOUR);
    expect(t.sentTo(AGENT)).toEqual([]);
    return t;
  };

  it('arrives as one alert, and one answer settles it', async () => {
    const t = await night();
    await t.wait(10 * HOUR);
    expect(t.sentTo(AGENT)).toHaveLength(1);
    expect(t.sentTo(AGENT)[0]).toContain('¿aceptan mascotas?');
    expect(t.sentTo(AGENT)[0]).toContain('También escribió:\n> "¿y expensas?"');
    expect(t.sentTo(AGENT)[0]).not.toContain('gracias');
    await t.agent('Sí, y son 50 mil');
    await t.wait(24 * HOUR);
    expect(t.sentTo(ANA)).toEqual([HOLDING, 'Sí, y son 50 mil']);
    expect(t.sentTo(AGENT)).toHaveLength(1);
  });

  it('never arrives when the agent answered in the inbox first', async () => {
    const t = await night();
    await t.inboxReply('Sí, y son 50 mil');
    await t.wait(24 * HOUR);
    expect(t.sentTo(AGENT)).toEqual([]);
  });

  it('never arrives when the buyer opted out', async () => {
    const t = await night();
    await t.buyer('BAJA');
    await t.wait(24 * HOUR);
    expect(t.sentTo(AGENT)).toEqual([]);
    expect(t.sentTo(ANA)).toEqual([HOLDING, GOODBYE]);
  });

  it('still arrives when the agent switched the AI off without reading it', async () => {
    const t = await day('down', { hours: true });
    await t.wait(13 * HOUR);
    await t.buyer('¿aceptan mascotas?');
    await t.wait(HOUR);
    await t.storage.setMode(ANA, 'paused');
    await t.wait(24 * HOUR);
    expect(t.sentTo(AGENT).map(brief)).toEqual(['preguntó: ¿aceptan mascotas?']);
  });

  it('arrives after a handback that asked again about a known question', async () => {
    const t = await day('down', { hours: true });
    await t.buyer('¿aceptan mascotas?');
    await t.command('/take');
    await t.buyer('¿y expensas?');
    await t.wait(13 * HOUR);
    const before = t.sentTo(AGENT).length;
    await t.inboxHandback();
    await t.wait(HOUR);
    await t.buyer('¿y balcón?');
    await t.wait(24 * HOUR);
    expect(t.sentTo(AGENT)).toHaveLength(before + 1);
    expect(t.sentTo(AGENT).at(-1)).toContain('¿y expensas?');
    expect(t.sentTo(AGENT).at(-1)).toContain('¿y balcón?');
  });

  it('is asked in one new alert when the chat goes back to the AI', async () => {
    const t = await night();
    await t.storage.setMode(ANA, 'taken_over');
    await t.inboxHandback();
    await t.wait(24 * HOUR);
    expect(t.sentTo(AGENT)).toHaveLength(1);
    expect(brief(t.sentTo(AGENT)[0]!)).toContain('¿aceptan mascotas?');
    expect(t.sentTo(AGENT)[0]).toContain('¿y expensas?');
  });
});

describe('suggest mode', () => {
  it('asks for approval once per question', async () => {
    const t = await day('suggest');
    await t.buyer('¿aceptan mascotas?');
    await t.buyer('ok gracias');
    await t.wait(MINUTE);
    await t.buyer('¿tiene cochera?');
    await t.wait(MINUTE);
    await t.agent('Sí a todo');
    await t.wait(HOUR);
    expect(t.sentTo(ANA)).toEqual(['Sí a todo']);
    expect(t.sentTo(AGENT)).toHaveLength(2);
    expect(await t.storage.getMode(ANA)).toBe('auto');
  });
});

/** Small seeded generator, so a failing day can be replayed by its number. */
function random(seed: number) {
  let state = seed + 0x6d2b79f5;
  return () => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  };
}

const YES = [
  'Claro', 'Sure', 'Bueno', 'Por favor', 'Certo', 'Pode', 'Sí', 'Dale', 'Ok',
  'Perfecto gracias', 'Please',
];
const THANKS = ['Gracias', '¡Muchas gracias!', 'Thanks!', 'Obrigado 🙏', '😊', 'Gracias, saludos'];

/** Tells one "Claro" of the day from another, with signs that mean nothing. */
const marked = (word: string, i: number) =>
  `${word}${i.toString(2).padStart(5, '0').replaceAll('0', '!').replaceAll('1', ',')}.`;

/** What they got since they last wrote has a question, or is from a person. */
function wantsAnswer(day: Day): boolean {
  const got = [];
  for (const row of [...day.transcript].reverse()) {
    const meta = (row.aiMeta ?? {}) as { deliveryState?: string };
    if (row.direction === 'in' && got.length > 0) break;
    if (!['out', 'agent_reply_in'].includes(row.direction)) continue;
    if (meta.deliveryState !== 'failed') got.push(row.bodyText ?? '');
  }
  return got.some((text) => text.includes('?') || /^persona|^Hola Ana/.test(text));
}

async function randomDay(seed: number): Promise<void> {
  const next = random(seed);
  const pick = <T>(items: readonly T[]): T =>
    items[Math.floor(next() * items.length)]!;
  const model = pick(['healthy', 'down', 'none', 'suggest'] as const);
  const t: Day = await day(model, { hours: next() < 0.5 });
  const log: string[] = [`seed ${seed}, ${model}`];
  const context = () =>
    `${log.join('\n')}\n--- Ana\n${t.sentTo(ANA).join('\n')}\n--- agent\n${t.sentTo(AGENT).join('\n')}`;

  const asked: string[] = [];
  /** Nothing in them to answer: the agent never hears of them. */
  const courtesies: string[] = [];
  /** Answered by a person who read the thread, or dropped by an opt-out. */
  const settled = new Set<string>();
  const personal = new Set<string>();
  /** How often each question may reach the agent: again after each handback. */
  const allowed = new Map<string, number>();
  const reached = (q: string) =>
    t.sentTo(AGENT).filter((m) => m.includes(q)).length;
  const answeredByAi = (q: string) =>
    t.sentTo(ANA).some((m) => m.startsWith('IA: ') && m.includes(q));
  const automatic = () => t.sentTo(ANA).filter((m) => !personal.has(m)).length;

  for (let i = 0; i < 25; i++) {
    const mode = await t.storage.getMode(ANA);
    const before = automatic();
    const unseen = asked.filter(
      (q) => !settled.has(q) && !answeredByAi(q) && reached(q) === 0,
    );
    const waiting = mode === 'escalated' || mode === 'reply_pending_approval';
    const off = mode === 'taken_over' || mode === 'paused';
    const event = pick([
      'question', 'question', 'question', 'thanks', 'yes', 'yes', 'file',
      ...(waiting || off ? ['relay', 'relay', 'inbox reply'] : []),
      ...(mode === 'reply_pending_approval' ? ['approve', 'approve'] : []),
      ...(waiting ? ['/take', '/pause'] : []),
      ...(off ? ['/handback', 'inbox handback'] : []),
      ...(waiting || off ? ['lost reply'] : []),
      ...(next() < 0.2 ? ['viewing notice', 'first touch'] : []),
      ...(mode === 'reply_pending_approval' ? ['old draft'] : []),
      ...(next() < 0.1 ? ['stop'] : []),
    ]);
    log.push(`${new Date().toISOString().slice(8, 19)} ${mode}: ${event} ${i}`);
    const q =
      event === 'file'
        ? `q${i}q.pdf`
        : event === 'yes'
          ? marked(pick(YES), i)
          : event === 'thanks'
            ? marked(pick(THANKS), i)
            : `¿q${i}q ${pick(['cochera', 'gas'])}?`;
    const answer = `persona ${i}`;
    switch (event) {
      case 'question':
      case 'file':
        // Whoever writes after opting out only gets one notice to the agent.
        if (mode !== 'opted_out') asked.push(q);
        await (event === 'file' ? t.photo(q) : t.buyer(q));
        break;
      case 'yes':
        log.push(`  ${q} ${wantsAnswer(t) ? 'is an answer' : 'is a nod'}`);
        if (!wantsAnswer(t)) courtesies.push(q);
        else if (mode !== 'opted_out') asked.push(q);
        await t.buyer(q);
        break;
      case 'thanks':
        courtesies.push(q);
        await t.buyer(q);
        break;
      case 'relay':
        personal.add(answer);
        for (const seen of asked) if (reached(seen) > 0) settled.add(seen);
        await t.agentTo(answer);
        break;
      case 'inbox reply':
        for (const seen of asked) settled.add(seen);
        await t.inboxReply(answer);
        break;
      // Neither settles anything: nobody read the thread, or nobody got it.
      case 'viewing notice':
        t.addOut('Recordatorio de tu visita', {
          source: 'viewing_notification',
          deliveryState: 'accepted',
        });
        break;
      case 'first touch':
        t.addOut(
          'Hola Ana, entró un depto para vos',
          { source: 'ai_assist', deliveryState: 'accepted' },
          `wa-first-touch:ana-${i}`,
        );
        break;
      // Parked by v1.4, which noted nothing about what it covers.
      case 'old draft':
        for (const row of t.transcript) {
          if ((row.aiMeta as { proposal?: true } | null)?.proposal) row.aiMeta = null;
        }
        break;
      case 'lost reply':
        if (mode === 'escalated') await t.storage.setMode(ANA, 'taken_over');
        t.addOut(answer, { source: 'manual_agent', deliveryState: 'failed' });
        break;
      case 'approve':
        await t.agent('OK');
        break;
      case 'inbox handback':
        await t.inboxHandback();
        break;
      case 'stop':
        for (const seen of asked) settled.add(seen);
        await t.buyer('BAJA');
        break;
      default:
        await t.command(event);
    }
    if (/handback|approve/.test(event)) {
      for (const seen of asked) {
        if (reached(seen) > 0) allowed.set(seen, (allowed.get(seen) ?? 1) + 1);
      }
    }
    const extra = automatic() - before;
    // An OK sends the draft; what the agent had not seen gets its own reply.
    const most = event === 'approve' && unseen.length > 0 ? 2 : 1;
    expect(extra, context()).toBeLessThanOrEqual(most);
    if (event === 'relay') {
      if (unseen.length === 0) expect(extra, context()).toBe(0);
      if (extra > 0) {
        expect(t.sentTo(ANA).at(-1), context()).not.toBe(HOLDING);
        expect(t.sentTo(ANA).at(-1), context()).not.toBe('IA: ficha');
      }
    }
    if (mode === 'opted_out') expect(extra, context()).toBe(0);
    await t.wait(pick([2_000, 2_000, MINUTE, HOUR, 5 * HOUR]));
    // Only a message to the buyer, never a timer, may come from the AI.
    expect(automatic() - before, context()).toBe(extra);
  }
  await t.wait(48 * HOUR);

  const off = ['taken_over', 'paused'].includes(await t.storage.getMode(ANA));
  for (const q of asked) {
    const times = reached(q);
    expect(times, `${q} too often\n${context()}`).toBeLessThanOrEqual(
      allowed.get(q) ?? 1,
    );
    if (settled.has(q) || answeredByAi(q) || model === 'none' || off) continue;
    expect(times, `${q} forgotten\n${context()}`).toBeGreaterThan(0);
  }
  if (model !== 'suggest') {
    for (const q of courtesies) {
      expect(reached(q), `${q} is courtesy\n${context()}`).toBe(0);
    }
  }
  // Whoever has the chat has heard of it: one notice stands until they answer.
  const { open } = readOpenThread(t.transcript);
  if (off && open.some((m) => !m.courtesy)) {
    expect(open.some((m) => m.forwarded), context()).toBe(true);
  }
}

/** `RANDOM_DAYS=20000` for a long run. */
const DAYS_PER_BLOCK = Number(process.env.RANDOM_DAYS ?? 400) / 20;

describe('any order of events', () => {
  it.each(Array.from({ length: 20 }, (_, i) => i))(
    'keeps the promises, days %#',
    async (block) => {
      const first = block * DAYS_PER_BLOCK;
      for (let seed = first; seed < first + DAYS_PER_BLOCK; seed++) {
        await randomDay(seed);
      }
    },
    600_000,
  );
});

describe('a chat of the website', () => {
  const VISITOR = 'web:2f1c7a52-0000-4000-8000-000000000001';

  it('is not offered for what the agent types on WhatsApp', async () => {
    const t = await day('down');
    await t.storage.setMode(VISITOR, 'taken_over');
    await t.agent('Te llamo hoy');
    expect(t.sentTo(AGENT).join()).not.toContain('web:');
    expect(t.sentTo(VISITOR)).toEqual([]);
  });

  it('is answered from the inbox, also when named by its code', async () => {
    const t = await day('down');
    await t.storage.setMode(VISITOR, 'escalated');
    await t.storage.setReplyToken(VISITOR, 'K7Q');
    await t.agent(`[#K7Q] Te llamo hoy`);
    expect(t.sentTo(VISITOR)).toEqual([]);
    expect(t.sentTo(AGENT).at(-1)).toMatch(/^No envié eso: visitante de la web/);
  });
});
