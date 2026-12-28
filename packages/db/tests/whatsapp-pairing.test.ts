/**
 * Every session row this app has ever written, against every server setting and
 * personal number. Each row is described by hand (whose it is, which number it
 * proves), and the model below uses only that description.
 */
import { describe, expect, it } from 'vitest';
import {
  whatsappPairing,
  whatsappServerOf,
  type WhatsappSessionRow,
  type WhatsappServer,
} from '../src/whatsapp-pairing';

const WORK = '5491144440000';
const META = '5491155550000';
const jid = (n: string) => `${n}@s.whatsapp.net`;

interface Shape {
  /** The transports it says something about, and the number it proves there. */
  evolution?: string | null;
  'meta-cloud'?: string | null;
  /** With WhatsApp off, or in development. */
  number: string | null;
  row: Partial<WhatsappSessionRow>;
}
const shapes: Record<string, Shape> = {
  'evolution, connect pressed': {
    evolution: null, number: null,
    row: { connectionType: 'evolution', phoneNumberId: 'reeltor_1' },
  },
  'evolution, scanned': {
    evolution: WORK, number: WORK,
    row: { connectionType: 'evolution', phoneNumberId: 'reeltor_1', workJid: jid(WORK) },
  },
  'evolution, scanned, device in the id': {
    evolution: WORK, number: WORK,
    row: { connectionType: 'evolution', phoneNumberId: 'reeltor_1', workJid: `${WORK}:12@s.whatsapp.net` },
  },
  'v1.4.0: evolution scanned over a Meta row': {
    evolution: WORK, number: WORK,
    row: { connectionType: 'evolution', phoneNumberId: 'reeltor_1', workJid: jid(WORK), displayPhoneNumber: `+${META}` },
  },
  // Either never scanned or scanned with the same number: the worker asks.
  'v1.4.0: evolution pressed over a Meta row': {
    evolution: META, number: META,
    row: { connectionType: 'evolution', phoneNumberId: 'reeltor_1', workJid: jid(META), displayPhoneNumber: `+${META}` },
  },
  'meta, own number': {
    'meta-cloud': META, number: META,
    row: { connectionType: 'meta-cloud', phoneNumberId: 'own-id', displayPhoneNumber: '+54 9 11 5555-0000' },
  },
  'meta, own number and jid': {
    'meta-cloud': META, number: META,
    row: { connectionType: 'meta-cloud', phoneNumberId: 'own-id', displayPhoneNumber: `+${META}`, workJid: jid(META) },
  },
  'meta, number not known': {
    'meta-cloud': null, number: null,
    row: { connectionType: 'meta-cloud', phoneNumberId: 'own-id' },
  },
  'v1.4.0: scanned over a Meta row without pressing Connect': {
    evolution: WORK, 'meta-cloud': META, number: META,
    row: { connectionType: 'meta-cloud', phoneNumberId: 'own-id', displayPhoneNumber: `+${META}`, workJid: jid(WORK) },
  },
  'old type, meta': {
    'meta-cloud': META, number: META,
    row: { connectionType: 'coexistence', phoneNumberId: 'own-id', displayPhoneNumber: `+${META}` },
  },
  'v1.4.0: scanned without pressing Connect': {
    evolution: WORK, 'meta-cloud': null, number: WORK,
    row: { connectionType: 'coexistence', workJid: jid(WORK) },
  },
  'nothing but a state': {
    evolution: null, 'meta-cloud': null, number: null, row: { connectionType: 'coexistence' },
  },
};
const states = {
  connected: { lastConnectedAt: new Date(), lastDisconnectReason: null },
  never: { lastConnectedAt: null, lastDisconnectReason: null },
  'logged out': { lastConnectedAt: new Date(), lastDisconnectReason: 'logged_out' },
  'never started': { lastConnectedAt: null, lastDisconnectReason: 'ECONNREFUSED' },
  'disconnected by hand': { lastConnectedAt: null, lastDisconnectReason: 'manual_disconnect' },
};
const personals = {
  none: null,
  blank: '  ',
  'the Evolution phone': '+54 9 11 4444-0000',
  'the Meta number': `+${META}`,
  another: '+5491166660000',
};

const off: WhatsappServer = {
  waTransport: 'disabled',
  metaAccessToken: null,
  metaPhoneNumberId: null,
  metaDisplayPhoneNumber: null,
  evolutionApiUrl: null,
  evolutionApiKey: null,
};
const meta = { ...off, waTransport: 'meta-cloud' as const, metaAccessToken: 't' };
const evolution = { ...off, waTransport: 'evolution' as const, evolutionApiUrl: 'u' };
const servers: Record<string, WhatsappServer> = {
  disabled: off,
  fake: { ...off, waTransport: 'fake' },
  'evolution without a key': evolution,
  evolution: { ...evolution, evolutionApiKey: 'k' },
  // What the other transport needs is often still filled in.
  'evolution, Meta ids left': {
    ...evolution, evolutionApiKey: 'k', metaAccessToken: 't', metaPhoneNumberId: 'server-id', metaDisplayPhoneNumber: `+${META}`,
  },
  'meta without a token': { ...meta, metaAccessToken: null, metaPhoneNumberId: 'server-id' },
  'meta, token only': meta,
  'meta, server number': { ...meta, metaPhoneNumberId: 'server-id', metaDisplayPhoneNumber: `+${META}` },
};

type Status = keyof typeof states;
function model(server: WhatsappServer, stored: { shape: Shape; status: Status } | null, personal: string | null) {
  const on = server.waTransport;
  const said = stored && (on === 'fake' || on === 'disabled' ? stored.shape.number : stored.shape[on]);
  const mine = said === undefined ? null : stored;
  // A phone gets unlinked; a Meta number is only off when the agent said so.
  const isOff =
    mine?.status === 'disconnected by hand' ||
    (on !== 'meta-cloud' && (mine?.status === 'logged out' || mine?.status === 'never started'));
  const proven = said ?? null;
  const number = proven ?? (on === 'meta-cloud' ? (server.metaDisplayPhoneNumber?.slice(1) ?? null) : null);
  const sendFrom =
    on === 'meta-cloud'
      ? (mine?.shape.row.phoneNumberId ?? server.metaPhoneNumberId)
      : null;
  const usable = {
    disabled: false,
    fake: !isOff,
    evolution: !!server.evolutionApiKey && mine?.status === 'connected' && proven !== null,
    'meta-cloud':
      !!server.metaAccessToken &&
      !!sendFrom &&
      // Without a row the server's own number works. Somebody else's row is no yes.
      (stored === null || (mine !== null && !isOff && (states[mine.status].lastConnectedAt !== null || proven === null))),
  }[on];
  const own = personal?.replace(/\D/g, '') || null;
  return {
    usable,
    page: usable ? 'connected' : isOff ? 'disconnected' : 'no_session',
    ownJid: number && jid(number),
    publicE164: proven && `+${proven}`,
    metaPhoneNumberId: sendFrom,
    agentJid: own && own !== number ? jid(own) : null,
    sameNumber: own !== null && own === number,
    noticesTo: usable && own && own !== number ? 'whatsapp' : 'email',
  };
}

describe.each(Object.entries(servers))('server: %s', (_name, server) => {
  it('agrees with the model for every row and personal number', () => {
    for (const [who, personal] of Object.entries(personals)) {
      const { session, ...none } = whatsappPairing(server, null, personal);
      expect(session).toBeNull();
      expect(none, `no row, ${who}`).toEqual(model(server, null, personal));
      for (const [name, shape] of Object.entries(shapes)) {
        for (const status of Object.keys(states) as Status[]) {
          const row: WhatsappSessionRow = {
            connectionType: '',
            phoneNumberId: null,
            displayPhoneNumber: null,
            workJid: null,
            ...shape.row,
            ...states[status],
          };
          const { session: said, ...found } = whatsappPairing(server, row, personal);
          expect(found, `${name}, ${status}, ${who}`).toEqual(
            model(server, { shape, status }, personal),
          );
          // Reasons and dates of the other transport are never shown.
          if (server.waTransport === 'evolution' && shape.evolution === undefined) {
            expect(said).toBeNull();
          }
        }
      }
    }
  });
});

it('reads blank and odd settings as not set', () => {
  expect(whatsappServerOf({ WA_TRANSPORT: ' Evolution ', EVOLUTION_API_KEY: ' ' })).toEqual({
    ...off,
    waTransport: 'evolution',
  });
  expect(whatsappServerOf({ WA_TRANSPORT: 'kapso' })).toEqual(off);
});
