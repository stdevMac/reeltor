/**
 * Connect, scan, close, Disconnect and a change of provider in any order: after
 * each step what the pages, the inbox and the worker read is what a few plain
 * facts about the agent's phones say.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { agentProfile, db, loadWhatsappPairing, users } from '@reeltor/db';
import { getPairedWorkPhone } from '@/lib/paired-work-phone';
import { getActivationState } from '@/lib/activation';

const agent = vi.hoisted(() => ({ id: '' }));
vi.mock('@/lib/ensure-user', () => ({
  ensureUser: async () => ({ id: agent.id }),
  UnauthenticatedError: class extends Error {},
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: async () => ({ user: { id: agent.id } }),
  ViewerReadOnlyError: class extends Error {},
  ForbiddenError: class extends Error {},
}));
vi.mock('@/lib/rate-limit', async (original) => ({
  ...(await original<object>()),
  checkRateLimit: async () => ({ allowed: true, retryAfter: 0 }),
}));
vi.mock('@/lib/wa-control', () => ({
  waPublisher: { publishCommand: vi.fn(async () => {}), publishEvent: vi.fn(async () => {}) },
}));

const created: string[] = [];
const metaId = `pn-${randomUUID()}`;
const META = '5491155550000';
let routes: Record<'connect' | 'disconnect' | 'webhook', (r: Request) => Promise<Response>>;
let status: (r: Request) => Promise<Response>;

beforeAll(async () => {
  for (const [key, value] of Object.entries({
    WA_META_ACCESS_TOKEN: 't',
    WA_META_PHONE_NUMBER_ID: metaId,
    WA_META_DISPLAY_PHONE_NUMBER: `+${META}`,
    EVOLUTION_API_URL: 'http://evolution.test',
    EVOLUTION_API_KEY: 'k',
    EVOLUTION_INSTANCE_NAME: 'reeltor',
  })) {
    vi.stubEnv(key, value);
  }
  const at = '../src/app/api/whatsapp';
  routes = {
    connect: (await import(`${at}/connect/route`)).POST,
    disconnect: (await import(`${at}/disconnect/route`)).POST,
    webhook: (await import(`${at}/evolution/webhook/route`)).POST,
  };
  status = (await import(`${at}/status/route`)).GET;
});
afterAll(async () => {
  vi.unstubAllEnvs();
  await db.delete(users).where(inArray(users.id, created));
});

const post = (path: keyof typeof routes, body: unknown = {}) =>
  routes[path](
    new Request('http://localhost/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json', apikey: 'k' },
      body: JSON.stringify(body),
    }),
  );
const evolutionSays = (data: object) =>
  post('webhook', {
    event: 'connection.update',
    instance: `reeltor_${agent.id.slice(0, 8)}`,
    data,
  });

type Provider = 'evolution' | 'meta-cloud';
/** What a person watching would say about the agent's WhatsApp. */
interface Facts {
  provider: Provider;
  /** Where they last pressed Connect or scanned. */
  chose: Provider | null;
  /** The phone they scanned since choosing Evolution. */
  phone: string | null;
  working: boolean;
  /** Why not, when it worked before or they said so. */
  off: 'by hand' | 'lost' | null;
  personal: string | null;
}

let seed = 11;
const pick = (n: number) => {
  seed = (seed * 48271) % 2147483647;
  return seed % n;
};
const phones = ['5491144440001', '5491144440002'];

const steps: Record<string, (f: Facts) => Promise<Facts>> = {
  connect: async (f) => {
    expect((await post('connect')).status).toBe(200);
    if (f.provider === 'meta-cloud') {
      return { ...f, chose: 'meta-cloud', phone: null, working: true, off: null };
    }
    const again = f.chose === 'evolution';
    return {
      ...f,
      chose: 'evolution',
      phone: again ? f.phone : null,
      working: again && f.working,
      off: null,
    };
  },
  scan: async (f) => {
    const phone = phones[pick(2)]!;
    await evolutionSays({ state: 'open', wuid: `${phone}@s.whatsapp.net` });
    if (f.provider !== 'evolution' || f.off === 'by hand') return f;
    return { ...f, chose: 'evolution', phone, working: true, off: null };
  },
  close: async (f) => {
    await evolutionSays({ state: 'close', statusReason: 401 });
    if (f.provider !== 'evolution' || f.chose !== 'evolution' || f.off === 'by hand') return f;
    return { ...f, working: false, off: 'lost' };
  },
  disconnect: async (f) => {
    expect((await post('disconnect')).status).toBe(202);
    return { ...f, working: false, off: 'by hand' };
  },
  'change of provider': async (f) => {
    const provider = f.provider === 'evolution' ? 'meta-cloud' : 'evolution';
    vi.stubEnv('WA_TRANSPORT', provider);
    return { ...f, provider };
  },
  'save personal number': async (f) => {
    const personal = [...phones, META, '5491166660000'][pick(4)]!;
    await db
      .update(agentProfile)
      .set({ personalWhatsappE164: `+${personal}` })
      .where(eq(agentProfile.userId, agent.id));
    return { ...f, personal };
  },
};

function expected(f: Facts) {
  const here = f.chose === f.provider;
  const usable =
    f.provider === 'meta-cloud' && f.chose === null
      ? // The number in the server settings needs no Connect.
        f.off === null
      : here && f.working;
  const number =
    f.provider === 'meta-cloud' ? META : here ? f.phone : null;
  return {
    usable,
    page: usable ? 'connected' : f.off && (here || f.chose === null) ? 'disconnected' : 'no_session',
    number,
    noticesTo: usable && f.personal && f.personal !== number ? 'whatsapp' : 'email',
    sendsFrom: f.provider === 'meta-cloud' ? metaId : null,
  };
}

it('every reader agrees with the facts after every step', async () => {
  for (let run = 0; run < 25; run++) {
    const id = randomUUID();
    agent.id = id;
    created.push(id);
    await db.insert(users).values({ id, email: `${id}@test.local` });
    await db
      .insert(agentProfile)
      .values({ userId: id, slug: `ev-${id}`, displayName: 'Ana' });
    const provider: Provider = pick(2) ? 'evolution' : 'meta-cloud';
    vi.stubEnv('WA_TRANSPORT', provider);
    let facts: Facts = {
      provider, chose: null, phone: null, working: false, off: null, personal: null,
    };
    const story: string[] = [provider];
    for (let i = 0; i < 14; i++) {
      const name = Object.keys(steps)[pick(Object.keys(steps).length)]!;
      story.push(name);
      facts = await steps[name]!(facts);
      const want = expected(facts);
      const p = await loadWhatsappPairing(id);
      const said = await (await status(new Request('http://localhost/x'))).json();
      expect(
        {
          usable: p.usable,
          page: p.page,
          number: p.ownJid?.split('@')[0] ?? null,
          noticesTo: p.noticesTo,
          sendsFrom: p.metaPhoneNumberId,
          statusSays: said.paired,
          guardKnows: (await getPairedWorkPhone(id))?.split('@')[0] ?? null,
          activation: (await getActivationState(id)).workWhatsapp,
        },
        story.join(' > '),
      ).toEqual({
        ...want,
        statusSays: want.usable,
        guardKnows: want.number,
        activation: want.usable,
      });
    }
    // One Meta number, one agent: leave it to the next one.
    await db.delete(users).where(eq(users.id, id));
  }
}, 60_000);
