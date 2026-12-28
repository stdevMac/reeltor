import { describe, expect, it } from 'vitest';
import type { ConversationMode } from '../src/messaging/state-machine';
import { AGENT, ANA, BETO, setup } from './helpers/engine-harness';

/**
 * Every thread mode against everything that can come in. Each cell must hold:
 *  (a) a buyer who writes gets an answer, or the agent is told;
 *  (b) nothing reaches Beto, who is waiting for something else;
 *  (c) the agent hears back about whatever they send, unless it simply went to
 *      the only buyer it could be for.
 */

type Harness = Awaited<ReturnType<typeof setup>>;

const EVENTS = {
  'buyer writes': (t: Harness) => t.say(ANA, '¿tiene cochera?'),
  'buyer sends a photo': (t: Harness) =>
    t.say(ANA, '[image]', { nonTextKind: 'image' }),
  'buyer opts out': (t: Harness) => t.say(ANA, 'BAJA'),
  'agent writes': (t: Harness) => t.say(AGENT, 'Te llamo hoy'),
  'agent quotes': async (t: Harness) =>
    t.say(AGENT, 'Te llamo hoy', { quotedMessageId: await alertAbout(t, ANA) }),
  'agent quotes an unknown message': (t: Harness) =>
    t.say(AGENT, 'Te llamo hoy', { quotedMessageId: 'unknown' }),
  'agent says OK': (t: Harness) => t.say(AGENT, 'OK'),
  'agent quotes with OK': async (t: Harness) =>
    t.say(AGENT, 'OK', { quotedMessageId: await alertAbout(t, ANA) }),
  'agent sends only a code': async (t: Harness) =>
    t.say(AGENT, `[#${(await t.storage.getReplyToken(ANA)) ?? 'ZZZ'}]`),
  'agent sends a photo': (t: Harness) =>
    t.say(AGENT, '[image]', { nonTextKind: 'image' }),
  'agent dictates': (t: Harness) =>
    t.say(AGENT, '[audio message]', {
      nonTextKind: 'audio',
      providerTranscript: 'Busca tres ambientes',
    }),
  '/take': (t: Harness) => t.say(AGENT, '/take'),
  '/pause': (t: Harness) => t.say(AGENT, '/pause'),
  '/handback': (t: Harness) => t.say(AGENT, '/handback'),
  '/resume': (t: Harness) => t.say(AGENT, '/resume'),
  '/note': (t: Harness) => t.say(AGENT, '/note tiene perro'),
  '/help': (t: Harness) => t.say(AGENT, '/help'),
  '/away': (t: Harness) => t.say(AGENT, '/away'),
  'buyer writes, WhatsApp to the agent is down': (t: Harness) => {
    t.breakSendsTo(AGENT);
    return t.say(ANA, '¿tiene cochera?');
  },
  'buyer writes, sends to the buyer fail': (t: Harness) => {
    t.breakSendsTo(ANA);
    return t.say(ANA, '¿tiene cochera?');
  },
  'agent quotes, sends to the buyer fail': async (t: Harness) => {
    const quotedMessageId = await alertAbout(t, ANA);
    t.breakSendsTo(ANA);
    await t.say(AGENT, 'Te llamo hoy', { quotedMessageId });
  },
} satisfies Record<string, (t: Harness) => Promise<unknown>>;
type EventName = keyof typeof EVENTS;

const NOTICES: Array<[RegExp, string]> = [
  // As an email: their words, and what we say about them.
  [/^¿tiene cochera\?$/, 'addition'],
  [/^¿tiene cochera\?\nLa IA está apagada en este chat\.$/, 'notice'],
  [/^¿tiene cochera\?\nHabía pedido que no le mandemos más mensajes/, 'came back'],
  [/ preguntó:/, 'alert'],
  [/ agregó:/, 'addition'],
  [/ escribió, y la IA está apagada/, 'notice'],
  [/ volvió a escribir después de pedir/, 'came back'],
  [/^Listo, para \+5491122223333/, 'done for Ana'],
  [/^Listo, para \+5491133334444/, 'done for Beto'],
  [/^No hice nada con eso/, 'which buyer?'],
  [/^No hay ningún comprador esperando/, 'nobody waiting'],
  [/^La IA está apagada para \+5491122223333/, 'AI off for Ana'],
  [/^La IA está apagada para \+5491133334444/, 'AI off for Beto'],
  [/^La IA está respondiendo a \+5491122223333/, 'AI on for Ana'],
  [/^No encontré ningún chat/, 'no such chat'],
  [/^¿Qué chat\?/, 'which chat?'],
  [/pidió no recibir más mensajes/, 'opted out'],
  [/^El archivo no se envió/, 'file not sent'],
  [/^Tu mensaje no le llegó/, 'not delivered'],
  [/^Comandos:/, 'help'],
  [/^Estás en pausa/, 'away'],
  [/Respondé OK para enviar/, 'draft'],
  [/#A3F/, 'cannot place it'],
  [/nota/i, 'note saved'],
];
const nameOf = (text: string) =>
  NOTICES.find(([pattern]) => pattern.test(text))?.[1] ?? `?? ${text}`;

async function alertAbout(t: Harness, jid: string): Promise<string> {
  const rows = t.transcript.filter(
    (row) => row.jid === jid && row.direction === 'escalation_out',
  );
  return (
    (rows.at(-1)?.aiMeta as { providerMessageId?: string } | undefined)
      ?.providerMessageId ?? 'unknown'
  );
}

/** Reach the mode the way it happens in real life. */
async function inMode(mode: ConversationMode, betoWaits: boolean) {
  let start = true;
  const t = await setup({
    decide: ({ buyerJid }) =>
      buyerJid === BETO || (start && mode !== 'reply_pending_approval')
        ? { kind: 'escalate' }
        : start
          ? { kind: 'draft', text: 'borrador' }
          : { kind: 'answer', text: 'respuesta' },
    setLeadAvailability: async () => 'ok',
    appendAgentNote: async () => true,
  });
  if (betoWaits) await t.say(BETO, 'hola');
  if (mode !== 'auto') await t.say(ANA, 'consulta');
  if (mode === 'taken_over' || mode === 'paused') {
    const code = await t.storage.getReplyToken(ANA);
    await t.say(AGENT, `${mode === 'paused' ? '/pause' : '/take'} [#${code}]`);
  }
  if (mode === 'opted_out') await t.say(ANA, 'BAJA');
  await t.settle();
  expect(await t.storage.getMode(ANA)).toBe(mode);
  start = false;
  return t;
}

async function run(mode: ConversationMode, event: EventName, betoWaits: boolean) {
  const t = await inMode(mode, betoWaits);
  const before = {
    ana: t.sentTo(ANA).length,
    beto: t.sentTo(BETO).length,
    agent: t.sentTo(AGENT).length,
    emails: t.emails.length,
  };
  await EVENTS[event](t);
  await t.settle();
  const beto = t.sentTo(BETO).slice(before.beto);
  const ana = t.sentTo(ANA).slice(before.ana);
  const agent = [
    ...t.sentTo(AGENT).slice(before.agent).map(nameOf),
    ...t.emails.slice(before.emails).map((email) => `email ${nameOf(email)}`),
  ];
  const after = await t.storage.getMode(ANA);
  const outcome = [
    ...ana.map((text) => `Ana: ${BUYER_TEXTS[text] ?? text}`),
    ...beto.map((text) => `Beto: ${text}`),
    ...agent.map((notice) => `agent: ${notice}`),
    ...(after === mode ? [] : [`→ ${after}`]),
  ].join(', ');
  return { ana, beto, agent, outcome };
}

const BUYER_TEXTS: Record<string, string> = {
  respuesta: 'answer',
  borrador: 'draft',
  'Perfecto, le estoy pasando esto a . Te contacta en breve.': 'holding',
  'Entendido, no te vamos a escribir más. ¡Gracias!': 'goodbye',
};

const MODES: ConversationMode[] = [
  'auto',
  'escalated',
  'reply_pending_approval',
  'taken_over',
  'paused',
  'opted_out',
];

/** One outcome per mode, in the order of MODES. */
type Row = [string, string, string, string, string, string];

/** Only Ana is around. */
const ALONE: Record<EventName, Row> = {
  'buyer writes': [
    'Ana: answer',
    'agent: addition',
    'agent: addition',
    'agent: notice',
    'agent: notice',
    'agent: came back',
  ],
  'buyer sends a photo': [
    'Ana: holding, agent: alert, → escalated',
    'agent: addition',
    'agent: addition',
    'agent: notice',
    'agent: notice',
    'agent: came back',
  ],
  'buyer opts out': [
    'Ana: goodbye, → opted_out',
    'Ana: goodbye, → opted_out',
    'Ana: goodbye, → opted_out',
    'Ana: goodbye, → opted_out',
    'Ana: goodbye, → opted_out',
    '',
  ],
  'agent writes': [
    'agent: nobody waiting',
    'Ana: Te llamo hoy, → auto',
    'Ana: Te llamo hoy, → auto',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: nobody waiting',
  ],
  'agent quotes': [
    'agent: cannot place it',
    'Ana: Te llamo hoy, → auto',
    'Ana: Te llamo hoy, → auto',
    'Ana: Te llamo hoy',
    'Ana: Te llamo hoy',
    'agent: opted out',
  ],
  'agent quotes an unknown message': [
    'agent: cannot place it',
    'agent: cannot place it',
    'agent: cannot place it',
    'agent: cannot place it',
    'agent: cannot place it',
    'agent: cannot place it',
  ],
  'agent says OK': [
    'agent: nobody waiting',
    'Ana: OK, → auto',
    'Ana: draft, → auto',
    'agent: nobody waiting',
    'agent: nobody waiting',
    'agent: nobody waiting',
  ],
  'agent quotes with OK': [
    'agent: cannot place it',
    'Ana: OK, → auto',
    'Ana: draft, → auto',
    'agent: nobody waiting',
    'agent: nobody waiting',
    'agent: opted out',
  ],
  'agent sends only a code': [
    'agent: cannot place it',
    'agent: cannot place it',
    'agent: cannot place it',
    'agent: cannot place it',
    'agent: cannot place it',
    'agent: cannot place it',
  ],
  'agent sends a photo': [
    'agent: file not sent',
    'agent: file not sent',
    'agent: file not sent',
    'agent: file not sent',
    'agent: file not sent',
    'agent: file not sent',
  ],
  'agent dictates': [
    'agent: nobody waiting',
    'agent: note saved',
    'agent: note saved',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: nobody waiting',
  ],
  '/take': [
    'agent: no such chat',
    'agent: AI off for Ana, → taken_over',
    'agent: AI off for Ana, → taken_over',
    'agent: no such chat',
    'agent: AI off for Ana, → taken_over',
    'agent: no such chat',
  ],
  '/pause': [
    'agent: no such chat',
    'agent: AI off for Ana, → paused',
    'agent: AI off for Ana, → paused',
    'agent: AI off for Ana, → paused',
    'agent: no such chat',
    'agent: no such chat',
  ],
  '/handback': [
    'agent: no such chat',
    'agent: no such chat',
    'agent: no such chat',
    'agent: AI on for Ana, → auto',
    'agent: AI on for Ana, → auto',
    'agent: no such chat',
  ],
  '/resume': [
    'agent: no such chat',
    'agent: no such chat',
    'agent: no such chat',
    'agent: AI on for Ana, → auto',
    'agent: AI on for Ana, → auto',
    'agent: no such chat',
  ],
  '/note': [
    'agent: nobody waiting',
    'agent: note saved',
    'agent: note saved',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: nobody waiting',
  ],
  '/help': [
    'agent: help',
    'agent: help',
    'agent: help',
    'agent: help',
    'agent: help',
    'agent: help',
  ],
  '/away': [
    'agent: away',
    'agent: away',
    'agent: away',
    'agent: away',
    'agent: away',
    'agent: away',
  ],
  'buyer writes, WhatsApp to the agent is down': [
    'Ana: answer',
    'agent: email addition',
    'agent: email addition',
    'agent: email notice',
    'agent: email notice',
    'agent: email came back',
  ],
  'buyer writes, sends to the buyer fail': [
    'agent: alert, → escalated',
    'agent: addition',
    'agent: addition',
    'agent: notice',
    'agent: notice',
    'agent: came back',
  ],
  'agent quotes, sends to the buyer fail': [
    'agent: cannot place it',
    'agent: not delivered',
    'agent: not delivered',
    'agent: not delivered',
    'agent: not delivered',
    'agent: opted out',
  ],
};

/** The rows that change when Beto is waiting for the agent too. */
const WITH_BETO: Partial<Record<EventName, Row>> = {
  'agent writes': [
    'Beto: Te llamo hoy',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: which buyer?',
    'Beto: Te llamo hoy, agent: done for Beto',
  ],
  'agent says OK': [
    'Beto: OK',
    'agent: which buyer?',
    'Ana: draft, agent: done for Ana, → auto',
    'agent: which buyer?',
    'agent: which buyer?',
    'Beto: OK, agent: done for Beto',
  ],
  'agent dictates': [
    'agent: note saved',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: note saved, agent: done for Beto',
  ],
  '/take': [
    'agent: AI off for Beto',
    'agent: which chat?',
    'agent: which chat?',
    'agent: which chat?',
    'agent: which chat?',
    'agent: AI off for Beto',
  ],
  '/pause': [
    'agent: AI off for Beto',
    'agent: which chat?',
    'agent: which chat?',
    'agent: which chat?',
    'agent: which chat?',
    'agent: AI off for Beto',
  ],
  '/note': [
    'agent: note saved',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: which buyer?',
    'agent: note saved, agent: done for Beto',
  ],
};

const cases = [false, true].flatMap((betoWaits) =>
  (Object.keys(EVENTS) as EventName[]).flatMap((event) =>
    MODES.map((mode, i) => ({
      event,
      mode,
      betoWaits,
      expected: ((betoWaits && WITH_BETO[event]) || ALONE[event])[i]!,
    })),
  ),
);

describe('every mode against every event', () => {
  it.each(cases)(
    '$event, $mode, Beto waiting: $betoWaits',
    async ({ event, mode, betoWaits, expected }) => {
      const { ana, beto, agent, outcome } = await run(mode, event, betoWaits);
      expect(outcome).toBe(expected);
      if (event.startsWith('buyer')) {
        // Silence is only right for a buyer who repeats an opt-out.
        if (!(event === 'buyer opts out' && mode === 'opted_out')) {
          expect([...ana, ...agent]).not.toEqual([]);
        }
        expect(beto).toEqual([]);
      } else {
        expect([...ana, ...beto, ...agent]).not.toEqual([]);
        // Whatever names or concerns Ana's chat never lands on Beto.
        if (event.includes('quotes') || agent.includes('which buyer?')) {
          expect(beto).toEqual([]);
        }
      }
    },
  );
});
