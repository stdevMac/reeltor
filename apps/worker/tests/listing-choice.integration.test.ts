/** Which listing a WhatsApp thread is about, and how it is named to the buyer. */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import type { LlmClient } from '@reeltor/conversation';
import { FakeTransport } from '@reeltor/messaging';
import type { Engine, EngineOptions } from '../src/messaging/engine';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let composition: typeof import('../src/messaging/composition');
const users: string[] = [];
let userId: string;
let buyer: string;
let transport: FakeTransport;
let engine: Engine;
let agentPhone: string;
let connect: (model: LlmClient | null) => Promise<void>;
let slug: string;

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.stubEnv('R2_PUBLIC_BASE_URL', 'https://media.test');
  vi.stubEnv('APP_URL', 'https://realtor.test');
  vi.resetModules();
  dbm = await import('@reeltor/db');
  composition = await import('../src/messaging/composition');
});

afterAll(async () => {
  vi.unstubAllEnvs();
  for (const id of users) await dbm.db.delete(dbm.users).where(eq(dbm.users.id, id));
});

/** What the AI proposes, by its number among the other listings. */
let suggested: number[] = [];
/** The AI's next words, instead of its usual ones. */
let says: string | null = null;
/** The AI answers about the garage, and asks something back about the balcony. */
const llm: LlmClient = {
  complete: async ({ user }) => {
    const usual = /terraza/.test(String(user).split('BUYER').at(-1)!)
      ? 'Sí, tiene terraza. ¿Cuántas personas son?'
      : 'Sí, tiene cochera.';
    const text = says ?? usual;
    return {
      text: JSON.stringify({
        answer: text,
        confidence: 0.99,
        mustEscalate: false,
        escalationReason: null,
        sendPhotos: false,
        suggestedListings: suggested,
      }),
      model: 'fake',
      costUsd: 0,
      promptTokens: 0,
      completionTokens: 0,
      reasoningTokens: 0,
      attempts: 1,
      fallbackUsed: false,
    };
  },
};

const phone = () => `54911${Math.floor(1e8 + Math.random() * 9e8)}@s.whatsapp.net`;

beforeEach(async () => {
  userId = randomUUID();
  users.push(userId);
  buyer = phone();
  const work = phone();
  agentPhone = phone();
  slug = `lc-${userId}`;
  suggested = [];
  says = null;
  await dbm.db.insert(dbm.users).values({ id: userId, email: `${userId}@test.local` });
  await dbm.db
    .insert(dbm.agentProfile)
    .values({ userId, slug, displayName: 'Ana', timezone: 'UTC' });
  await dbm.markWaConnected(userId, work, 'evolution');
  connect = async (model) => {
    transport = new FakeTransport({ ownJid: work });
    await transport.connect();
    engine = composition.buildAgentEngine({
      userId,
      agentLocale: 'es-AR',
      agentWorkOwnJid: work,
      agentPersonalJid: agentPhone,
      transport,
      llm: model,
      onError: () => {},
    });
    (engine as unknown as { opts: { jitter: unknown } }).opts.jitter = undefined;
    engine.attach();
  };
  await connect(null);
});

async function addListing(n: number, extra: object = {}) {
  const [row] = await dbm.db
    .insert(dbm.listings)
    .values({
      userId,
      slug: `casa-${n}`,
      addressFull: `Secreta ${n}`,
      addressPublicPart: `Barrio ${n}`,
      status: 'active',
      isPublished: true,
      createdAt: new Date(n * 1000),
      ...extra,
    })
    .returning();
  return row!;
}

async function write(text: string, fromJid = buyer) {
  transport.emitIncoming({
    fromJid,
    fromName: 'Carla',
    text,
    timestamp: new Date(),
    providerMessageId: randomUUID(),
    isGroup: false,
    isBroadcast: false,
    isFromMe: false,
  } as never);
  do await engine.drain();
  while (!engine.idle);
}
const thread = async () =>
  (
    await dbm.db.select().from(dbm.conversations).where(eq(dbm.conversations.userId, userId))
  )[0]!;
const lastReply = () => transport.sent.filter((m) => m.jid === buyer).at(-1)?.text ?? '';

it('follows the buyer to the listing whose button they tapped', async () => {
  const [a, b] = [await addListing(1), await addListing(2)];
  await write('Hola, me interesa Barrio 1 [#casa-1]');
  expect((await thread()).listingId).toBe(a.id);
  await write('Hola, me interesa Barrio 2 [#casa-2]');
  expect(await thread()).toMatchObject({ listingId: b.id });
  expect(lastReply()).toContain('Barrio 2');

  // Neither a passing mention nor somebody else's link moves the thread.
  await write('¿y tiene cochera como Barrio 1?');
  await write('vi esto [#otra-casa]');
  expect((await thread()).listingId).toBe(b.id);
});

it('takes the number of "none of these" for what it says', async () => {
  for (let n = 1; n <= 12; n++) await addListing(n);
  await write('Hola, busco casa');
  expect(lastReply()).toContain('9. ');
  expect(lastReply()).not.toContain('Barrio 9');
  const asked = transport.sent.filter((m) => m.jid === buyer).length;
  await write('9');
  expect(await thread()).toMatchObject({ listingId: null, mode: 'awaiting_agent' });
  expect(
    transport.sent.filter((m) => m.jid === buyer).slice(asked).map((m) => m.text).join(),
  ).not.toContain('Barrio 1');
});

it('captions a suggested listing without what the agent hides', async () => {
  const row = await addListing(1, {
    neighborhood: 'Palermo',
    propertyType: 'house',
    addressPublicPart: null,
    fieldVisibility: { neighborhood: 'private' },
  });
  await dbm.db
    .insert(dbm.listingPhotos)
    .values({ listingId: row.id, r2Key: 'listings/a.jpg', orderIndex: 0, isPublic: true } as never);
  const { opts } = engine as unknown as { opts: EngineOptions };
  const photos = await opts.resolvePortfolioPhotos!([row.id], 'es');
  expect(photos.map((p) => p.caption)).toEqual(['Casa']);
});

/** Two listings that take visits, any day. */
async function visitable(autonomyLevel: 'auto' | 'suggest' = 'auto') {
  await dbm.db
    .update(dbm.agentProfile)
    .set({ autonomyLevel })
    .where(eq(dbm.agentProfile.userId, userId));
  await dbm.db.insert(dbm.availabilityWindows).values(
    [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      userId,
      weekday,
      startMinute: 9 * 60,
      endMinute: 18 * 60,
    })),
  );
  await connect(llm);
  const facts = {
    acceptsViewings: true,
    descriptionLong: 'Tiene cochera cubierta y terraza.',
  };
  return [await addListing(1, facts), await addListing(2, facts)] as const;
}
const visits = () =>
  dbm.db.select().from(dbm.viewings).where(eq(dbm.viewings.userId, userId));
const got = () => transport.sent.filter((m) => m.jid === buyer).map((m) => m.text ?? '');
const told = () => transport.sent.filter((m) => m.jid === agentPhone).map((m) => m.text ?? '');
const agent = (text: string) => write(text, agentPhone);
const mode = async (to: 'taken_over' | 'auto') =>
  dbm.db
    .update(dbm.conversations)
    .set({ mode: to })
    .where(eq(dbm.conversations.userId, userId));
/** As the inbox and the reminder sender store what they sent. */
async function other(bodyText: string, aiMeta: Record<string, unknown>) {
  await dbm.db.insert(dbm.messages).values({
    conversationId: (await thread()).id,
    direction: 'out',
    bodyText,
    aiMeta,
  });
}
const INBOX = { source: 'manual_agent' };
const REMINDER = { source: 'viewing_notification', viewingNotice: true };

it('drops a draft about the listing the buyer has left', async () => {
  const [a, b] = await visitable('suggest');
  await write('Hola, quiero visitar Barrio 1 [#casa-1]');
  expect(got()).toEqual([]);
  expect((await thread()).pendingDraft).toContain(a.id);

  await write('Mejor quiero visitar esta [#casa-2]');
  expect((await thread()).pendingDraft).toContain(b.id);
  expect(told().join()).toContain('ahora pregunta por otra propiedad');
  await agent('OK');
  expect(got()).toHaveLength(1);
  expect(got()[0]).toContain('(Barrio 2)');
  await write('1');
  // The visit is held for the agent; only the words wait for their OK.
  expect((await visits()).map((v) => v.listingId)).toEqual([b.id]);
});

it.each([
  ['text', { kind: 'text', text: 'Acepta mascotas' }],
  ['photos', { kind: 'photos', text: 'Fotos', photoCount: 2 }],
  ['video', { kind: 'video', text: 'El video' }],
  ['question', { kind: 'text', text: '¿Cuál?', listingId: null }],
] as const)('does not send an approved %s draft in a chat about another', async (_, draft) => {
  const [a, b] = await visitable('suggest');
  await write('Hola, quiero visitar Barrio 1 [#casa-1]');
  const { encodePendingDraft } = await import('../src/messaging/pending-draft');
  // The thread moved without a word from the buyer, e.g. by a merge.
  await dbm.db
    .update(dbm.conversations)
    .set({ listingId: b.id, pendingDraft: encodePendingDraft({ listingId: a.id, ...draft }) })
    .where(eq(dbm.conversations.userId, userId));
  await agent('OK');
  expect(got()).toEqual([]);
  expect(told().at(-1)).toContain('ya no es sobre la propiedad');
  expect(await thread()).toMatchObject({ pendingDraft: null, mode: 'awaiting_agent' });
  await agent(`${/\[#\w+\]/.exec(told().at(-1)!)![0]} Sí, aceptan`);
  expect(got().join()).toContain('Sí, aceptan');
});

const offered = async () => {
  const pair = await visitable();
  await write('Hola, quiero visitar Barrio 1 [#casa-1]');
  expect(got().at(-1)).toContain('(Barrio 1)');
  expect(got().at(-1)).toContain('\n2. ');
  return pair;
};

it('books the time picked after a side question, once, and names the property', async () => {
  const [a] = await offered();
  await write('¿tiene cochera?');
  expect(got().at(-1)).toContain('cochera');
  await write('2');
  expect((await visits()).map((v) => v.listingId)).toEqual([a.id]);
  expect(got().at(-1)).toContain('Reservado de forma tentativa (Barrio 1, ');
  await write('2');
  expect(await visits()).toHaveLength(1);
});

it.each(['Quiero visitar las dos', 'Quiero visitar ambas', 'Can I visit both?'])(
  'asks with which of the two suggested to start: %s',
  async (text) => {
    await offered();
    await addListing(3, { acceptsViewings: true });
    suggested = [1, 2];
    await write('¿qué otras propiedades tenés?');
    await write(text);
    expect(got().at(-1)).toMatch(/\n1\. Barrio [23]\n2\. Barrio [23]/);
    expect(await visits()).toHaveLength(0);
  },
);

it('asks which one with the OK of the agent', async () => {
  await visitable('suggest');
  await addListing(3, { acceptsViewings: true });
  await write('Hola, ¿tiene cochera? [#casa-1]');
  await agent('OK');
  suggested = [1, 2];
  await write('¿qué otras propiedades tenés?');
  await agent('OK');
  await write('¿La puedo visitar?');
  await agent('OK');
  expect(got().at(-1)).toMatch(/\n1\. Barrio [23]\n2\. Barrio [23]\n3\. Barrio 1/);
  expect(told().join()).not.toContain('ya no es sobre la propiedad');
});

it.each(['quiero visitar la de Palermo', 'Me gustó la de Palermo, ¿la puedo visitar?'])(
  'asks which of the two in the same area: %s',
  async (text) => {
    const [a, b] = await offered();
    for (const { id } of [a, b])
      await dbm.db.update(dbm.listings).set({ neighborhood: 'Palermo' }).where(eq(dbm.listings.id, id));
    await addListing(3, { acceptsViewings: true, neighborhood: 'Belgrano' });
    suggested = [1, 2];
    await write('¿qué otras propiedades tenés?');
    await write(text);
    expect(got().at(-1)).toMatch(/\n1\. Palermo · Barrio 2\n2\. Palermo · Barrio 1/);
    await write('1');
    expect((await thread()).listingId).toBe(b.id);
  },
);

it.each(['¿La de Barrio 2 tiene cochera?', '¿Ese tiene cochera?'])(
  'remembers the one suggested after a question about it: %s',
  async (question) => {
    await offered();
    suggested = [1];
    await write('¿qué otras propiedades tenés?');
    suggested = [];
    await write(question);
    await write('Genial, ¿la puedo visitar?');
    expect(got().at(-1)).toMatch(/\n1\. Barrio 2\n2\. Barrio 1/);
  },
);

/** Barrio 2 was proposed in a chat about Barrio 1. */
const proposed = async () => {
  await offered();
  suggested = [1];
  await write('¿qué otras propiedades tenés?');
  suggested = [];
};

it.each([
  '¿Dónde está? Me gustaría visitarla',
  'Hola, ¿cómo está? Quiero visitarla',
  '¿A cuánto está? ¿Se puede visitar?',
  'donde esta? quiero visitarla',
  'Onde está? Quero visitar',
  '¿Queda cerca de Barrio 1? Me gustaría visitarla',
  '¿Queda lejos de la de Barrio 1? Quiero visitarla',
  'Is it close to Barrio 1? Can I visit it?',
  'Me gusta más que Barrio 1, ¿puedo visitarla?',
  'It is bigger than the one in Barrio 1, can I visit it?',
])('takes the one just suggested: %s', async (text) => {
  await proposed();
  await write(text);
  expect(got().at(-1)).toContain('(Barrio 2)');
});

it.each(['Prefiero esta, quiero visitarla', 'I prefer this one, can I visit it?', 'Quiero visitar esta casa'])(
  'stays with the one of the chat: %s',
  async (text) => {
    await proposed();
    await write(text);
    expect(got().at(-1)).toContain('(Barrio 1)');
  },
);

it.each(['¿Dónde está?', '¿En qué piso está?', '¿Queda cerca de Barrio 1?'])(
  'still knows what was suggested after: %s',
  async (question) => {
    await proposed();
    await write(question);
    await write('Quiero visitarla');
    expect(got().at(-1)).toMatch(/\n1\. Barrio 2\n2\. Barrio 1/);
  },
);

it.each([
  'This one is too expensive, can I visit the other one?',
  'Esta no me gusta, ¿puedo visitar la otra?',
  'Esta es muy cara, ¿puedo hacer una visita?',
])('takes the other one: %s', async (text) => {
  await proposed();
  await write(text);
  expect(got().at(-1)).toContain('(Barrio 2)');
});

it.each([
  'Me gusta más la de Barrio 2 que esta, ¿la puedo visitar?',
  'I like the Barrio 2 one better than this one, can I visit it?',
  'Esta no, la de Barrio 2. ¿Puedo visitarla?',
])('asks when both are named: %s', async (text) => {
  await proposed();
  await write(text);
  expect(got().at(-1)).toMatch(/\n1\. Barrio 2\n2\. Barrio 1/);
});

const CABILDO = { neighborhood: 'Belgrano', addressPublicPart: 'Av. Cabildo 2000' };
it.each(['Quiero visitar la de Cabildo', '¿Puedo visitar el de Cabildo al 2000?', 'Quiero visitar el depto de Cabildo 2000'])(
  'knows a listing by its street: %s',
  async (text) => {
    const [, b] = await offered();
    await dbm.db.update(dbm.listings).set(CABILDO).where(eq(dbm.listings.id, b.id));
    await write(text);
    expect((await thread()).listingId).toBe(b.id);
  },
);

it.each(['Quiero visitar la de Recoleta', 'Quiero visitar la de Cabildo 3500'])(
  'asks which one when it knows none by that name: %s',
  async (text) => {
    const [a, b] = await offered();
    await dbm.db.update(dbm.listings).set(CABILDO).where(eq(dbm.listings.id, b.id));
    await write(text);
    expect(got().at(-1)).toMatch(/\n1\. (?:Barrio 1\n2\. Belgrano|Belgrano\n2\. Barrio 1)/);
    await write('la de Cabildo');
    expect((await thread()).listingId).toBe(b.id);
    expect(a.id).not.toBe(b.id);
  },
);

it.each(['Quiero el 2', 'La 2 me interesa'])('takes the answer to which one: %s', async (text) => {
  const [a] = await offered();
  await write('Quiero visitar la de Recoleta');
  await write('Creo que la 2 o 1');
  expect(got().at(-1)).toMatch(/\n1\. Barrio 1\n2\. Barrio 2/);
  await write(text);
  expect((await thread()).listingId).not.toBe(a.id);
});

it('without a model tells the agent what is no pick of the times', async () => {
  await visitable();
  await connect(null);
  await write('Hola, quiero visitar Barrio 1 [#casa-1]');
  expect(got().at(-1)).toContain('asistente automático');
  await write('Ninguno me sirve, trabajo hasta tarde');
  expect(told().join()).toContain('Ninguno me sirve');
  expect(got().at(-1)).not.toContain('Estos son los datos');
});

it('says that two visits are waiting instead of calling a free time taken', async () => {
  await offered();
  await addListing(3, { acceptsViewings: true });
  for (const home of ['Barrio 1', 'Barrio 2', 'Barrio 3']) {
    await write(`quiero visitar ${home}`);
    await write('1');
  }
  expect(await visits()).toHaveLength(2);
  expect(got().at(-1)).toContain('ya tenés dos visitas');
});

it('shows the times again when the assistant asked something in between', async () => {
  await offered();
  await write('¿tiene terraza?');
  expect(got().at(-1)).toContain('?');
  await write('2');
  expect(await visits()).toHaveLength(0);
  expect(got().at(-1)).toContain('\n2. ');
  await write('2');
  expect(await visits()).toHaveLength(1);
});

it.each([
  ['the inbox', () => other('¿Cuántos van a venir?', INBOX)],
  ['the phone', async () => {
    await write('quiero hablar con una persona');
    await agent('¿Cuántos van a venir?');
  }],
  ['a reminder', () => other('Mañana es tu visita', REMINDER)],
])('takes no number for a visit after a message from %s', async (_, send) => {
  await offered();
  await send();
  await write('2');
  expect(await visits()).toHaveLength(0);
});

it('takes no number for an offer the buyer had not seen yet', async () => {
  await visitable('suggest');
  await write('Hola, quiero visitar Barrio 1 [#casa-1]');
  await write('1');
  await agent('OK');
  expect(got()[0]).toContain('\n1. ');
  expect(await visits()).toHaveLength(0);
});

it('takes a message that never arrived for nothing', async () => {
  await offered();
  await other('¿Cuántos van a venir?', { ...INBOX, deliveryState: 'failed' });
  await write('2');
  expect(await visits()).toHaveLength(1);
});

it('takes a number for a listing only as the answer to that question', async () => {
  const [, b] = await visitable();
  await write('Hola, busco casa');
  expect(got().at(-1)).toContain('2. Barrio 2');
  await other('¿Cuántos son?', INBOX);
  await mode('taken_over');
  await write('2');
  await write('vivo en Barrio 1');
  expect((await thread()).listingId).toBeNull();
  await mode('auto');
  await write('busco casa');
  await write('2');
  expect((await thread()).listingId).toBe(b.id);
});

it('takes the number for what was listed then, not now', async () => {
  const [a, b] = await visitable();
  await write('Hola, busco casa');
  await dbm.db.update(dbm.listings).set({ status: 'sold' }).where(eq(dbm.listings.id, a.id));
  await addListing(3);
  await write('2');
  expect((await thread()).listingId).toBe(b.id);
});

it.each([
  ['quiero visitar la de Barrio 2', true],
  ['¿Puedo visitar la casa en barrio 2?', true],
  ['can I visit the one in Barrio 2?', true],
  ['vivo en Barrio 2, ¿puedo visitar mañana?', false],
  ['quiero visitar, ¿es más linda que Barrio 2?', false],
  ['quiero agendar una visita para Barrio 2', true],
  ['book a viewing for the Barrio 2 one', true],
  ['quiero visitar la de Barrio 1 y la de Barrio 2', false],
  ['quiero visitar la de Barrio 22', false],
  ['can I see the one in Barrio 2 instead?', true],
  ['Puedo visitar la de Barrio 2 con mi esposa este sábado?', true],
  ['¿Y la de Barrio 2? ¿La puedo visitar esta semana?', true],
  ['posso visitar a casa em Barrio 2?', true],
  ['Ya vi la de Barrio 2 y no me gustó, quiero visitar esta', false],
  ['¿Puedo visitar esta en vez de la de Barrio 2?', false],
  ['I saw the one in Barrio 2 already, can I visit this one?', false],
  ['Vivo en una casa en Barrio 2 y quiero visitar esta', false],
  ['Tengo que vender mi casa en Barrio 2, ¿puedo visitar igual?', false],
  ['No me convenció la de Barrio 2, ¿puedo visitar esta?', false],
])('%s: moves the thread %s', async (text, moves) => {
  const [a, b] = await offered();
  await write(text);
  expect((await thread()).listingId).toBe(moves ? b.id : a.id);
  if (!moves) return;
  expect(got().at(-1)).toContain('(Barrio 2)');
  await write('1');
  expect((await visits()).map((v) => v.listingId)).toEqual([b.id]);
});

it('knows which one was just suggested', async () => {
  const [, b] = await offered();
  suggested = [1];
  await write('¿qué otras propiedades tenés?');
  await write('quiero visitar esa');
  expect((await thread()).listingId).toBe(b.id);
});

it.each(['Sí, quiero verla', '¿La puedo visitar?', 'Can I see it?', 'Quero visitar'])(
  '%s: goes to the only one suggested',
  async (text) => {
    const [, b] = await offered();
    suggested = [1];
    await write('¿qué otras propiedades tenés?');
    await write(text);
    expect((await thread()).listingId).toBe(b.id);
    expect(got().at(-1)).toContain('(Barrio 2)');
  },
);

it.each([
  ['1', 1],
  ['Barrio 3', 2],
  ['3', 0],
] as const)('asks which one to visit when several were suggested: %s', async (reply, index) => {
  const pair = await offered();
  const rows = [...pair, await addListing(3, { acceptsViewings: true })];
  const listed = (await dbm.db.select().from(dbm.listings).where(eq(dbm.listings.userId, userId)));
  expect(listed).toHaveLength(3);
  suggested = [1, 2];
  await write('¿qué otras propiedades tenés?');
  await write('¿La puedo visitar?');
  expect(got().at(-1)).toMatch(/3\. Barrio 1/);
  await write(reply === '1' ? String(1 + got().at(-1)!.split('\n').findIndex((l) => /Barrio 2/.test(l)) - 1) : reply);
  expect((await thread()).listingId).toBe(rows[index]!.id);
  expect(got().at(-1)).toContain('\n2. ');
  expect(got().at(-1)).toContain(`(Barrio ${index + 1})`);
});

it.each([
  'Me gustó Barrio 3, ¿se puede visitar?',
  'I like the Barrio 3 one, can I visit?',
  'Me interesa Barrio 3, quiero agendar una visita',
])('%s: takes the one named among those suggested', async (text) => {
  await offered();
  const c = await addListing(3, { acceptsViewings: true });
  suggested = [1, 2];
  await write('¿qué otras propiedades tenés?');
  await write(text);
  expect((await thread()).listingId).toBe(c.id);
});

/** The thread is about Barrio 1; asked for a visit after two suggestions. */
async function askedWhich() {
  const [a, b] = await offered();
  const c = await addListing(3, { acceptsViewings: true });
  suggested = [1, 2];
  await write('¿qué otras propiedades tenés?');
  await write('¿La puedo visitar?');
  expect(got().at(-1)).toMatch(/1\. Barrio 2\n2\. Barrio 3\n3\. Barrio 1/);
  return { a, b, c };
}

it('tells apart two in the same area, and asks again when the answer fits both', async () => {
  const [a, b] = await offered();
  const c = await addListing(3, { acceptsViewings: true, neighborhood: 'Belgrano' });
  await dbm.db.update(dbm.listings).set({ neighborhood: 'Belgrano' }).where(eq(dbm.listings.id, b.id));
  await write('Quiero visitar la de Belgrano');
  const asked = /1\. Belgrano · Barrio 2\n2\. Belgrano · Barrio 3\n3\. Barrio 1/;
  expect(got().at(-1)).toMatch(asked);
  await write('la de Belgrano');
  expect(got().at(-1)).toMatch(asked);
  expect((await thread()).listingId).toBe(a.id);
  await write('2');
  expect((await thread()).listingId).toBe(c.id);
});

it.each([
  'quiero visitar la 2', 'la 2', '2 por favor', 'la segunda', 'I want to visit number 2', 'quero visitar a 2',
])('takes "%s" for an answer to "which one?"', async (answer) => {
  const { c } = await askedWhich();
  await write(answer);
  expect((await thread()).listingId).toBe(c.id);
  await write('1');
  expect((await visits()).map((v) => v.listingId)).toEqual([c.id]);
});

it.each([
  'Quiero coordinar una visita al departamento de Belgrano',
  'quiero agendar una visita al depto de Belgrano',
  'quiero visitar el depto de la calle Cabildo 2000',
  'quiero visitar la casa que está en Belgrano',
  'agendar visita Belgrano',
  'Quero agendar uma visita na casa de Belgrano',
  'Quero visitar no apartamento de Belgrano',
])('%s: moves to the one they name', async (text) => {
  const [, b] = await offered();
  await dbm.db
    .update(dbm.listings)
    .set({ neighborhood: 'Belgrano', addressPublicPart: 'Cabildo 2000' })
    .where(eq(dbm.listings.id, b.id));
  await write(text);
  expect((await thread()).listingId).toBe(b.id);
});

it('asks when they name another in words we do not know', async () => {
  const [a, b] = await offered();
  await dbm.db.update(dbm.listings).set({ neighborhood: 'Belgrano' }).where(eq(dbm.listings.id, b.id));
  await write('Belgrano me encanta, ¿se puede visitar?');
  expect(got().at(-1)).toMatch(/1\. Belgrano\n2\. Barrio 1/);
  expect((await thread()).listingId).toBe(a.id);
});

it('stays when the other name only says where this one is', async () => {
  const [, b] = await offered();
  await dbm.db.update(dbm.listings).set({ neighborhood: 'Belgrano' }).where(eq(dbm.listings.id, b.id));
  await write('quiero visitar, ¿queda cerca de Belgrano?');
  expect(got().at(-1)).toContain('(Barrio 1)');
});

it('asks again when a visit is wanted but not to which one', async () => {
  const { a } = await askedWhich();
  const asked = got().at(-1);
  await write('quiero visitar la más linda');
  expect(got().at(-1)).toBe(asked);
  await write('quiero visitar esta');
  expect(got().at(-1)).toContain('Barrio 1');
  expect((await thread()).listingId).toBe(a.id);
});

it.each(['ninguna', '4'])('passes "%s" of those we asked about on to the agent', async (answer) => {
  await askedWhich();
  await write(answer);
  expect((await thread()).mode).toBe('awaiting_agent');
});

it.each([
  'posso visitar no sábado?',
  'quero visitar no fim de semana',
  '¿puedo verla el sábado? no trabajo ese día',
  'quiero verla, no importa el horario',
  "Can I see it on Saturday? I don't work then",
])('%s: is about the one just suggested', async (text) => {
  const [, b] = await offered();
  suggested = [1];
  await write('¿qué otras propiedades tenés?');
  await write(text);
  expect((await thread()).listingId).toBe(b.id);
});

it('asks which one when the "no" may be about the one suggested', async () => {
  const [a] = await offered();
  suggested = [1];
  await write('¿qué otras propiedades tenés?');
  await write('no me gusta, quiero visitar');
  expect(got().at(-1)).toMatch(/1\. Barrio 2\n2\. Barrio 1/);
  expect((await thread()).listingId).toBe(a.id);
});

it.each([
  ['Cancelar', false],
  ['Hola, cancelar', false],
  ['¿Podemos verla el viernes en vez del jueves?', false],
  ['¿Puedo visitarla el viernes?', false],
  ['¿Me podés dar otro horario para visitar?', false],
  ['Confirmo la visita', false],
  ['Gracias! nos vemos mañana en la visita', false],
  ['Ya no me interesa la visita', false],
  ['Quiero cancelar la visita', true],
  ['No puedo ir mañana, ¿me mandás más fotos?', false],
  ['Cancelo la visita, el precio es muy alto', true],
])('gives a visit they want to change to the agent: %s', async (text, othersSuggested) => {
  const [a] = await offered();
  await write('1');
  expect(await visits()).toHaveLength(1);
  if (othersSuggested) {
    suggested = [1];
    await write('¿qué otras propiedades tenés?');
  }
  const before = got().length;
  await write(text);
  expect(got().slice(before).join()).not.toContain('\n2. ');
  expect(told().join()).toContain(text);
  expect(await thread()).toMatchObject({ mode: 'awaiting_agent', listingId: a.id });
});

it.each(['2 gracias', 'Sí, la 2', 'El segundo', '2\nGracias'])('books the time picked with "%s"', async (text) => {
  await offered();
  await write(text);
  expect(await visits()).toHaveLength(1);
});

it('still takes "Cancelar" for a stop word without a visit', async () => {
  await offered();
  await write('Cancelar');
  expect((await thread()).mode).toBe('opted_out');
});

it('gives a visit they want to change to the agent', async () => {
  await offered();
  await write('1');
  expect(await visits()).toHaveLength(1);
  const before = got().length;
  await write('Necesito cancelar la visita');
  expect(got().slice(before).join()).not.toContain('\n2. ');
  expect(told().join()).toContain('Necesito cancelar la visita');
  expect((await thread()).mode).toBe('awaiting_agent');
});

it('forgets what was suggested once the buyer has moved on', async () => {
  const [a] = await offered();
  const c = await addListing(3, { acceptsViewings: true, neighborhood: 'Barrio 3' });
  suggested = [1];
  await write('¿qué otras propiedades tenés?');
  suggested = [];
  await write('prefiero esta, ¿tiene cochera?');
  await write('quiero visitar esa casa');
  expect((await thread()).listingId).toBe(a.id);

  suggested = [1];
  await write('¿qué otras propiedades tenés?');
  suggested = [];
  await write('¿Puedo visitar esa casa mañana? [#casa-3]');
  expect((await thread()).listingId).toBe(c.id);
  await write('¿Puedo visitar esa casa mañana?');
  expect((await thread()).listingId).toBe(c.id);
});

it('knows the area of the listing it is about, also when that one is not in the list', async () => {
  const palermo = { neighborhood: 'Palermo', addressPublicPart: null, acceptsViewings: true };
  await addListing(1, palermo);
  for (let n = 2; n <= 25; n++) await addListing(n);
  const last = await addListing(26, palermo);
  await connect(llm);
  await write('Hola, me interesa Departamento en Palermo [#casa-26]');
  await write('Quiero visitar el departamento en Palermo');
  expect((await thread()).listingId).toBe(last.id);
});

it('does not take a number for a time when it answers a newer list', async () => {
  await offered();
  suggested = [1];
  says = 'También tengo estas:\n1. Barrio 2\n2. Barrio 3\nDecime cuál te interesa.';
  await write('¿qué otras propiedades tenés?');
  says = null;
  await write('2');
  expect(await visits()).toEqual([]);
});

it('takes the answer to "which property?" the next morning, but no old time', async () => {
  const [, b] = await visitable();
  const nightPasses = async () => {
    const { sql } = await import('drizzle-orm');
    await dbm.db
      .update(dbm.messages)
      .set({ createdAt: sql`${dbm.messages.createdAt} - interval '10 hours'` })
      .where(eq(dbm.messages.conversationId, (await thread()).id));
  };
  await write('Hola, busco casa');
  await nightPasses();
  await write('2');
  expect((await thread()).listingId).toBe(b.id);
  await write('quiero visitar');
  expect(got().at(-1)).toContain('\n2. ');
  await nightPasses();
  await write('2');
  expect(await visits()).toEqual([]);
});

it('offers times to somebody who asks for a tour', async () => {
  await visitable();
  await write('Hi, I like it [#casa-1]');
  await write('Can I schedule a tour for tomorrow?');
  expect(got().at(-1)).toContain('\n2. ');
});

it('puts a new buyer where the listing is whose button they tapped', async () => {
  const boss = randomUUID();
  users.push(boss);
  await dbm.db.insert(dbm.users).values({ id: boss, email: `${boss}@test.local` });
  const { org } = await dbm.createOrganization({ ownerUserId: boss, name: 'Equipo' });
  await dbm.db.insert(dbm.orgMembers).values({ orgId: org.id, userId, role: 'agent' });
  try {
    const mine = await addListing(1, { orgId: org.id });
    const colleagues = await addListing(2, { orgId: org.id, userId: boss });
    await dbm.db.update(dbm.users).set({ activeOrgId: null }).where(eq(dbm.users.id, userId));
    for (const listing of [mine, colleagues]) {
      buyer = phone();
      await write(`Hola, me interesa [#${listing.slug}]`);
      const [conversation] = await dbm.db
        .select()
        .from(dbm.conversations)
        .where(eq(dbm.conversations.buyerJid, buyer));
      expect(conversation).toMatchObject({ userId, orgId: org.id, listingId: listing.id });
    }
  } finally {
    await dbm.db.delete(dbm.conversations).where(eq(dbm.conversations.orgId, org.id));
    await dbm.db.delete(dbm.leads).where(eq(dbm.leads.orgId, org.id));
    await dbm.db.delete(dbm.listings).where(eq(dbm.listings.orgId, org.id));
    await dbm.db.delete(dbm.organizations).where(eq(dbm.organizations.id, org.id));
  }
});

/** Small seeded generator: a failing day can be replayed by its number. */
function random(seed: number) {
  let state = seed + 0x6d2b79f5;
  return (below: number) => {
    state = Math.imul(state ^ (state >>> 15), state | 1);
    state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
    return ((state ^ (state >>> 14)) >>> 0) % below;
  };
}

/**
 * Days made of listing switches, offers, side questions and messages from the
 * agent. What a number means is read from the bubbles alone, as a buyer would.
 */
it.each(Array.from({ length: Number(process.env.RANDOM_CHOICE_DAYS ?? 25) }, (_, n) => n))(
  'books only what the buyer picked, day %i',
  async (seed) => {
    const pick = random(seed);
    const rows = await visitable(pick(4) === 0 ? 'suggest' : 'auto');
    const log: string[] = [];
    /** Everything the buyer sees, in order. */
    const seen: { text: string; from: 'ai' | 'person' }[] = [];
    let counted = 0;
    const collect = () => {
      const all = got();
      for (const text of all.slice(counted)) {
        const from = relayed.has(text) ? 'person' : 'ai';
        seen.push({ text, from });
        log.push(`   -> ${text.replaceAll('\n', ' / ')}`);
      }
      counted = all.length;
    };
    // An "OK" with nothing to approve reaches the buyer as the agent's words.
    const relayed = new Set<string>(['OK']);
    const label = (at: Date) =>
      new Intl.DateTimeFormat('es', {
        timeZone: 'UTC',
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      }).format(at);
    /** The visit a number picks: from the last bubble that is not an aside. */
    const meant = (n: number) => {
      for (const { text, from } of [...seen].reverse()) {
        if (from === 'person') return null;
        if (/horarios para visitar/.test(text)) {
          const time = new RegExp(`^${n}\\. (.*)$`, 'm').exec(text)?.[1];
          return time ? { barrio: /\((Barrio \d)\)/.exec(text)![1]!, time } : null;
        }
        if (/^1\. /m.test(text) || /\?/.test(text) || /Reservado/.test(text)) return null;
      }
      return null;
    };
    const fromPerson = async (text: string, aiMeta: Record<string, unknown>) => {
      if (!(await thread())) return;
      await other(text, aiMeta);
      seen.push({ text, from: 'person' });
    };
    let turn = 0;
    /** Numbers written while the AI was off. */
    const waiting: number[] = [];
    const steps: [string, () => Promise<unknown>][] = [
      ['tap 1', () => write('Me interesa [#casa-1]')],
      ['tap 2', () => write('Me interesa [#casa-2]')],
      ['visit', () => write('quiero visitar')],
      ['visit', () => write('quiero visitar')],
      ['visit 1', () => write('quiero visitar la de Barrio 1')],
      ['visit 2', () => write('quiero visitar la de Barrio 2')],
      ['garage', () => write('¿tiene cochera?')],
      ['terrace', () => write('¿tiene terraza?')],
      ['human', () => write('quiero hablar con una persona')],
      ['inbox', () => fromPerson('¿Cuántos van?', INBOX)],
      ['reminder', () => fromPerson('Recordatorio', REMINDER)],
      ['ok', () => agent('OK')],
      ['relay', () => {
        const text = `¿Cuántos son? ${++turn}`;
        relayed.add(text);
        return agent(text);
      }],
      ['handback', async () => {
        if ((await thread()).mode === 'opted_out') return;
        await mode('auto');
        await engine.resumeThread(buyer);
        do await engine.drain();
        while (!engine.idle);
      }],
    ];
    await write('Hola, me interesa [#casa-1]');
    collect();
    for (let i = 0; i < 14; i++) {
      const before = await visits();
      let expected: ReturnType<typeof meant> = null;
      let allowed: ReturnType<typeof meant>[] = [];
      const wasOn = (await thread()).mode === 'auto';
      // A number that waited for the AI picks what it picked when written.
      if (wasOn) waiting.length = 0;
      const about = async (choice: ReturnType<typeof meant>) => {
        // They tapped another listing since: the times were not for that one.
        const { listingId } = await thread();
        const now = rows.find((r) => r.id === listingId)?.addressPublicPart;
        return choice?.barrio === now ? choice : null;
      };
      if (pick(3) === 0) {
        const n = 1 + pick(3);
        expected = await about(meant(n));
        log.push(`${n} (${JSON.stringify(expected)}, ${(await thread()).mode})`);
        await write(String(n));
        waiting.push(n);
      } else {
        const [name, step] = steps[pick(steps.length)]!;
        log.push(name);
        const picks = await Promise.all(waiting.map((n) => about(meant(n))));
        await step();
        if (name === 'handback') allowed = picks;
      }
      collect();
      const booked = (await visits())
        .filter((v) => !before.some((old) => old.id === v.id))
        .map((v) => ({
          barrio: rows.find((r) => r.id === v.listingId)!.addressPublicPart!,
          time: label(v.startAt),
        }));
      // A buyer can hold two visits at a time.
      if (expected && wasOn && before.length < 2)
        expect(booked, log.join('\n')).toEqual([expected]);
      for (const visit of booked)
        expect([expected, ...allowed], log.join('\n')).toContainEqual(visit);
    }
  },
  // Many turns each: a busy machine takes its time.
  120_000,
);

it('stops answering at the monthly AI reply cap of the member', async () => {
  const { org } = await dbm.createOrganization({ ownerUserId: userId, name: 'Equipo' });
  await dbm.db
    .update(dbm.orgMembers)
    .set({ monthlyMessageCap: 1 })
    .where(eq(dbm.orgMembers.orgId, org.id));
  await dbm.db
    .update(dbm.users)
    .set({ activeOrgId: org.id })
    .where(eq(dbm.users.id, userId));
  await dbm.db
    .update(dbm.agentProfile)
    .set({ autonomyLevel: 'auto' })
    .where(eq(dbm.agentProfile.userId, userId));
  await addListing(1, { orgId: org.id, descriptionLong: 'Tiene cochera cubierta.' });
  await connect(llm);
  await write('Hola, ¿tiene cochera? [#casa-1]');
  expect(lastReply()).toContain('Sí, tiene cochera.');
  const counted = async () =>
    (await dbm.db.select().from(dbm.usageCounters).where(eq(dbm.usageCounters.orgId, org.id)))[0]?.count;
  expect((await thread()).orgId).toBe(org.id);
  expect(await counted()).toBe(1);
  await write('¿tiene cochera techada?');
  expect(lastReply()).not.toContain('Sí, tiene cochera.');
  expect((await thread()).mode).toBe('awaiting_agent');
  expect(await counted()).toBe(1);
});
