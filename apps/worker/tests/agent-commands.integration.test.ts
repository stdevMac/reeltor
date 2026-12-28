/**
 * Every way an agent can name a chat from their phone, against every small set of
 * chats: the one acted on is the one a simple model names, and nobody else hears.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { FakeTransport } from '@reeltor/messaging';
import type { Engine } from '../src/messaging/engine';
import type { ConversationMode } from '../src/messaging/state-machine';
import { encodePendingDraft } from '../src/messaging/pending-draft';
import { resolveWorkerTestDatabaseUrl } from './worker-test-database-url.js';

process.env.DATABASE_URL = resolveWorkerTestDatabaseUrl();

let dbm: typeof import('@reeltor/db');
let composition: typeof import('../src/messaging/composition');
let storageModule: typeof import('../src/messaging/storage-drizzle');
let recorderModule: typeof import('../src/messaging/message-recorder');
let ana: string;
let orgId: string;

const MODES = ['auto', 'escalated', 'reply_pending_approval', 'taken_over', 'paused'] as const;
type Mode = (typeof MODES)[number];
interface Chat {
  /** Two chats with the same number are one buyer, in private and in the team. */
  buyer: number;
  team: boolean;
  mode: Mode;
}
interface Layout {
  /** The most recently active one first. */
  chats: Chat[];
  teamIsOpen: boolean;
}

/** The same "random" layouts on every run. */
function layouts(count: number): Layout[] {
  let seed = 7;
  const pick = (n: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % n;
  };
  return Array.from({ length: count }, (_, i) => {
    const chats: Chat[] = [];
    while (chats.length < (i % 3) + 1) {
      const chat = { buyer: pick(2), team: pick(2) === 1, mode: MODES[pick(MODES.length)]! };
      if (!chats.some((c) => c.buyer === chat.buyer && c.team === chat.team)) chats.push(chat);
    }
    return { chats, teamIsOpen: pick(2) === 1 };
  });
}

type Names =
  | { code: (code: string) => string }
  | 'quote'
  | 'nobody'
  | 'a stranger'
  /** Quotes the "how did it go?" of a visit: the older or the newer one. */
  | { prompt: 0 | 1 }
  | 'a lost quote';
interface Form {
  names: Names;
  /** Without the code. */
  says: string;
  /** Visits the agent was asked about and has not answered. */
  visits?: 1 | 2;
  /** The outcome these words stand for, if any. */
  outcome?: 'attended' | 'no_show' | 'cancelled_onsite';
}

const forms: Record<string, Form> = {
  'a quote': { names: 'quote', says: 'Te llamo hoy' },
  'a quote with OK': { names: 'quote', says: 'OK' },
  '#ABC first': { names: { code: (c) => `#${c} Te llamo\nhoy` }, says: 'Te llamo\nhoy' },
  '#abc first': { names: { code: (c) => `#${c.toLowerCase()} Te llamo hoy` }, says: 'Te llamo hoy' },
  '[#abc] first': { names: { code: (c) => `[#${c.toLowerCase()}] Te llamo hoy` }, says: 'Te llamo hoy' },
  '#abc: first': { names: { code: (c) => `#${c.toLowerCase()}: Te llamo hoy` }, says: 'Te llamo hoy' },
  '[#ABC] on its own line': { names: { code: (c) => `[#${c}]\nTe llamo hoy` }, says: 'Te llamo hoy' },
  '[#ABC] last': { names: { code: (c) => `Te llamo hoy [#${c}]` }, says: 'Te llamo hoy' },
  '#abc OK': { names: { code: (c) => `#${c.toLowerCase()} OK` }, says: 'OK' },
  'OK #abc': { names: { code: (c) => `OK #${c.toLowerCase()}` }, says: 'OK' },
  'a code that is nobody’s': { names: 'a stranger', says: 'Te llamo hoy' },
  'only text': { names: 'nobody', says: 'Te llamo hoy' },
  'text with another #': { names: 'nobody', says: '#sanTelmo unidad #205: te llamo' },
  'only OK': { names: 'nobody', says: 'OK' },
  'a number': { names: 'nobody', says: '1' },
  'a number with a code, with a visit to report': {
    names: { code: (c) => `#${c} 1` },
    says: '1',
    outcome: 'attended',
    visits: 1,
  },
  'a number in the quote of a chat, with a visit to report': {
    names: 'quote',
    says: '1',
    outcome: 'attended',
    visits: 1,
  },
  ...Object.fromEntries(
    (
      [
        ['1', 'attended'],
        ['2.', 'no_show'],
        ['3', 'cancelled_onsite'],
        ['No vino', 'no_show'],
        ['sí', undefined],
        ['Te llamo hoy', undefined],
        ['OK', undefined],
      ] as const
    ).flatMap(([says, outcome]) => [
      [`"${says}" with one visit to report`, { names: 'nobody', says, outcome, visits: 1 } as Form],
      [`"${says}" with two visits to report`, { names: 'nobody', says, outcome, visits: 2 } as Form],
      [`"${says}" quoting the only visit`, { names: { prompt: 0 }, says, outcome, visits: 1 } as Form],
      [`"${says}" quoting the older visit`, { names: { prompt: 0 }, says, outcome, visits: 2 } as Form],
      [`"${says}" quoting the newer visit`, { names: { prompt: 1 }, says, outcome, visits: 2 } as Form],
      [`"${says}" quoting a message we do not know`, { names: 'a lost quote', says, outcome, visits: 1 } as Form],
    ]),
  ),
  ...Object.fromEntries(
    ['/take', '/handback', '/pause', '/resume'].flatMap((slash) => [
      [slash, { names: 'nobody', says: slash } as Form],
      [`${slash} #abc`, { names: { code: (c) => `${slash} #${c.toLowerCase()}` }, says: slash }],
      [`#abc ${slash}`, { names: { code: (c) => `#${c.toLowerCase()} ${slash}` }, says: slash }],
      [`${slash} in a quote`, { names: 'quote', says: slash } as Form],
      [`${slash} with a stranger’s code`, { names: 'a stranger', says: slash } as Form],
    ]),
  ),
};

/** What should happen, written without looking at how the engine does it. */
function model(chats: Chat[], form: Form, named: Chat | null) {
  const nothing = { chat: null, buyerGets: null, mode: null, visit: null as number | null };
  const only = (...modes: Mode[]) => {
    const found = chats.filter((c) => modes.includes(c.mode));
    return found.length === 1 ? found[0]! : null;
  };
  const approves = form.says === 'OK' || form.says === 'sí';
  if (form.names === 'a stranger' || form.names === 'a lost quote') return nothing;
  if (typeof form.names === 'object' && 'prompt' in form.names) {
    return form.outcome ? { ...nothing, visit: form.names.prompt } : nothing;
  }
  if (form.outcome && form.visits && !named) {
    const buyerWaits = chats.some(
      (c) => c.mode === 'escalated' || c.mode === 'reply_pending_approval',
    );
    return form.visits === 1 && !buyerWaits ? { ...nothing, visit: 0 } : nothing;
  }

  if (form.says.startsWith('/')) {
    const turnsOff = { '/take': 'taken_over', '/pause': 'paused' }[form.says] as Mode | undefined;
    const chat =
      named ??
      (form.says === '/take'
        ? only('escalated', 'reply_pending_approval', 'paused')
        : form.says === '/pause'
          ? only('escalated', 'reply_pending_approval', 'taken_over')
          : only('taken_over', 'paused'));
    if (!chat) return nothing;
    const off = chat.mode === 'taken_over' || chat.mode === 'paused';
    return { ...nothing, chat, mode: turnsOff ?? (off ? ('auto' as const) : chat.mode) };
  }

  const parked = chats.filter((c) => c.mode === 'reply_pending_approval');
  const chat =
    named ??
    (approves && parked.length > 0
      ? only('reply_pending_approval')
      : only('escalated', 'reply_pending_approval'));
  if (!chat) return nothing;
  const waiting = chat.mode === 'escalated' || chat.mode === 'reply_pending_approval';
  if (approves && !waiting) return { ...nothing, chat, mode: chat.mode };
  return {
    ...nothing,
    chat,
    mode: waiting ? ('auto' as const) : chat.mode,
    buyerGets:
      approves && chat.mode === 'reply_pending_approval'
        ? 'draft'
        : `${form.says}\n— Ana`,
  };
}

const phone = () => `54911${Math.floor(1e8 + Math.random() * 9e8)}@s.whatsapp.net`;

beforeAll(async () => {
  const globals = globalThis as { __reeltorDb__?: unknown; __reeltorPgClient__?: unknown };
  globals.__reeltorDb__ = undefined;
  globals.__reeltorPgClient__ = undefined;
  vi.resetModules();
  dbm = await import('@reeltor/db');
  composition = await import('../src/messaging/composition');
  storageModule = await import('../src/messaging/storage-drizzle');
  recorderModule = await import('../src/messaging/message-recorder');
  ana = randomUUID();
  await dbm.db
    .insert(dbm.users)
    .values({ id: ana, email: `${ana}@test.local`, name: 'Ana' });
  await dbm.db
    .insert(dbm.agentProfile)
    .values({ userId: ana, slug: `cmd-${ana}`, displayName: 'Ana', timezone: 'UTC' });
  const { org } = await dbm.createOrganization({ ownerUserId: ana, name: 'Equipo' });
  orgId = org.id;
});

const clean = async () => {
  await dbm.db.delete(dbm.viewings).where(eq(dbm.viewings.userId, ana));
  await dbm.db
    .delete(dbm.jobOutbox)
    .where(sql`${dbm.jobOutbox.payload}->'notification'->>'userId' = ${ana}`);
  await dbm.db.delete(dbm.leads).where(eq(dbm.leads.userId, ana));
  await dbm.db.delete(dbm.conversations).where(eq(dbm.conversations.userId, ana));
};

afterAll(async () => {
  await clean();
  await dbm.db.delete(dbm.users).where(eq(dbm.users.id, ana));
  await dbm.db.delete(dbm.organizations).where(eq(dbm.organizations.id, orgId));
});

async function world({ chats, teamIsOpen }: Layout, visits: number) {
  await clean();
  await dbm.db
    .update(dbm.users)
    .set({ activeOrgId: teamIsOpen ? orgId : null })
    .where(eq(dbm.users.id, ana));
  const buyers = [phone(), phone()];
  const storage = new storageModule.DrizzleConversationStorage(ana);
  const recorder = new recorderModule.DrizzleMessageRecorder(ana);
  const seeded = [];
  for (const [i, chat] of chats.entries()) {
    const buyerJid = buyers[chat.buyer]!;
    const alert = `alert-${randomUUID()}`;
    const draft = `Borrador ${i}`;
    const id = await dbm.runInThreadWorkspace(
      { conversationId: null, orgId: chat.team ? orgId : null },
      async () => {
        await storage.setMode(buyerJid, 'escalated');
        const row = await recorder.recordOutbound(buyerJid, 'Carla espera', 'escalation_out', {
          ...(chat.mode === 'reply_pending_approval' ? { proposal: true } : {}),
        });
        await recorder.settleOutbound(row!, alert);
        const code = (await storage.getReplyToken(buyerJid))!;
        await storage.setMode(buyerJid, chat.mode as ConversationMode);
        await storage.setReplyToken(buyerJid, code);
        if (chat.mode === 'reply_pending_approval') {
          await storage.setPendingDraft(
            buyerJid,
            encodePendingDraft({ kind: 'text', text: draft, proposalId: alert }),
          );
        }
        return (await storage.getConversationId(buyerJid))!;
      },
    );
    const [row] = await dbm.db
      .update(dbm.conversations)
      .set({ lastMessageAt: new Date(Date.now() - i * 3_600_000) })
      .where(eq(dbm.conversations.id, id))
      .returning();
    seeded.push({ chat, id, buyerJid, alert, draft, code: row!.replyToken! });
  }
  const asked = [];
  for (let i = 0; i < visits; i++) {
    // The second one is in the other workspace, and was asked about later.
    const [visit] = await dbm.db
      .insert(dbm.viewings)
      .values({
        userId: ana,
        orgId: i === 1 ? orgId : null,
        buyerName: `Visitante ${i}`,
        startAt: new Date(Date.now() - (5 - i) * 3_600_000),
        endAt: new Date(Date.now() - (4 - i) * 3_600_000),
        status: 'confirmed',
        source: 'public_page',
        outcomePromptedAt: new Date(Date.now() - (2 - i) * 3_600_000),
      })
      .returning();
    const prompt = `prompt-${randomUUID()}`;
    await dbm.db.insert(dbm.jobOutbox).values({
      topic: 'viewing-notification',
      dedupeKey: `outcome:${visit!.id}`,
      availableAt: new Date(),
      payload: {
        notification: { kind: 'agent_outcome_prompt', userId: ana, viewingId: visit!.id },
        agentDelivery: { state: 'accepted', providerMessageId: prompt },
      },
    });
    asked.push({ id: visit!.id, prompt });
  }
  return { seeded, asked };
}

const LAYOUTS = layouts(30);

describe('a command acts on the chat the agent means', () => {
  it.each(Object.entries(forms))('%s', async (_name, form) => {
    for (const layout of LAYOUTS) {
      const targets =
        form.names === 'quote' || (typeof form.names === 'object' && 'code' in form.names)
          ? layout.chats
          : [null];
      for (const named of targets) {
        const { seeded, asked } = await world(layout, form.visits ?? 0);
        const target = seeded.find((s) => s.chat === named);
        const work = phone();
        const personal = phone();
        const transport = new FakeTransport({ ownJid: work });
        await transport.connect();
        const errors: unknown[] = [];
        const engine: Engine = composition.buildAgentEngine({
          userId: ana,
          agentName: 'Ana',
          agentLocale: 'es-AR',
          agentWorkOwnJid: work,
          agentPersonalJid: personal,
          transport,
          llm: null,
          onError: (err) => errors.push(err),
        });
        (engine as unknown as { opts: { jitter: unknown } }).opts.jitter = undefined;
        engine.attach();

        const strange = ['ZZZ', 'ZZY', 'ZZX', 'ZZW'].find(
          (code) => !seeded.some((s) => s.code === code),
        );
        await transport.emitIncoming({
          fromJid: personal,
          fromName: 'Ana',
          text:
            typeof form.names === 'object' && 'code' in form.names
              ? form.names.code(target!.code)
              : form.names === 'a stranger'
                ? `#${strange!.toLowerCase()} ${form.says}`
                : form.says,
          timestamp: new Date(),
          providerMessageId: randomUUID(),
          quotedMessageId:
            form.names === 'quote'
              ? target!.alert
              : form.names === 'a lost quote'
                ? randomUUID()
                : typeof form.names === 'object' && 'prompt' in form.names
                  ? asked[form.names.prompt]!.prompt
                  : null,
          isGroup: false,
          isBroadcast: false,
          isFromMe: false,
        } as never);
        do await engine.drain();
        while (!engine.idle);

        const expected = model(layout.chats, form, named);
        const acted = seeded.find((s) => s.chat === expected.chat);
        const text = expected.buyerGets === 'draft' ? acted!.draft : expected.buyerGets;
        const rows = await dbm.db
          .select()
          .from(dbm.conversations)
          .where(eq(dbm.conversations.userId, ana));
        const said = await dbm.db
          .select()
          .from(dbm.messages)
          .where(
            inArray(
              dbm.messages.conversationId,
              seeded.map((s) => s.id),
            ),
          );
        const visits = await dbm.db
          .select()
          .from(dbm.viewings)
          .where(eq(dbm.viewings.userId, ana));
        const told = transport.sent.filter((m) => m.jid === personal).map((m) => m.text);
        expect(
          {
            toBuyers: transport.sent
              .filter((m) => m.jid !== personal)
              .map((m) => [m.jid, m.text]),
            stored: said
              .filter((m) => m.direction !== 'escalation_out')
              .map((m) => [m.conversationId, m.bodyText]),
            modes: Object.fromEntries(rows.map((r) => [r.id, r.mode])),
            visits: asked.map((a) => visits.find((v) => v.id === a.id)!.outcome),
            // Recording it is confirmed, by name.
            confirmed: told.some((t) =>
              t.includes(`Anotado para la visita`) && t.includes(`con Visitante ${expected.visit}`),
            ),
            // The agent always hears back when the buyer got nothing.
            silent:
              text === null &&
              told.length === 0,
            errors,
          },
          JSON.stringify({ ...layout, named }),
        ).toEqual({
          toBuyers: text === null ? [] : [[acted!.buyerJid, text]],
          stored: text === null ? [] : [[acted!.id, text]],
          modes: Object.fromEntries(
            seeded.map((s) => {
              const mode = s === acted ? expected.mode : s.chat.mode;
              return [s.id, mode === 'escalated' ? 'awaiting_agent' : mode];
            }),
          ),
          visits: asked.map((_, i) => (i === expected.visit ? form.outcome : null)),
          confirmed: expected.visit !== null,
          silent: false,
          errors: [],
        });
      }
    }
  }, 60_000);
});
