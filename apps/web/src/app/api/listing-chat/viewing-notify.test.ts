import { describe, expect, it } from 'vitest';
import {
  listingChatHoldNotifyIntent,
  listingChatNoSlotsEscalation,
} from './viewing-notify';

describe('listingChatHoldNotifyIntent', () => {
  it('builds the same agent_new_request outbox class as a public hold', () => {
    const intent = listingChatHoldNotifyIntent({
      viewingId: 'v1',
      userId: 'u1',
      buyerName: 'Camila',
      startAtIso: '2026-06-08T17:00:00.000Z',
      listingLabel: 'Recoleta',
      agentPersonalJid: '5491100000000@s.whatsapp.net',
      inboxUrl: 'https://example.com/es-AR/app/inbox',
      agentTimezone: 'America/Argentina/Buenos_Aires',
      locale: 'es-AR',
    });
    expect(intent.topic).toBe('viewing-notification');
    expect(intent.dedupeKey).toBe('viewing-request_v1');
    expect(intent.payload.notification).toMatchObject({
      kind: 'agent_new_request',
      userId: 'u1',
      viewingId: 'v1',
      buyerName: 'Camila',
    });
    expect(intent.payload.email).toBeUndefined();
  });

  it('falls back to a generic buyer name so email+ICS is never malformed', () => {
    const intent = listingChatHoldNotifyIntent({
      viewingId: 'v1',
      userId: 'u1',
      buyerName: '   ',
      startAtIso: '2026-06-08T17:00:00.000Z',
      endAtIso: '2026-06-08T17:30:00.000Z',
      listingLabel: 'Recoleta',
      agentPersonalJid: null,
      inboxUrl: 'https://example.com/en/app/inbox',
      agentTimezone: 'UTC',
      locale: 'en',
      agentEmail: 'agent@example.com',
      agentDisplayName: 'Ana',
      agentLocale: 'en',
    });
    expect(intent.payload.notification).toMatchObject({ buyerName: 'A buyer' });
    expect(intent.payload.email).toMatchObject({ buyerName: 'A buyer' });
  });

  it('attaches the same email + ICS block as the public book form', () => {
    const intent = listingChatHoldNotifyIntent({
      viewingId: 'v1',
      userId: 'u1',
      buyerName: 'Camila',
      startAtIso: '2026-06-08T17:00:00.000Z',
      endAtIso: '2026-06-08T17:30:00.000Z',
      listingLabel: 'Recoleta',
      agentPersonalJid: '5491100000000@s.whatsapp.net',
      inboxUrl: 'https://example.com/es-AR/app/inbox',
      agentTimezone: 'America/Argentina/Buenos_Aires',
      locale: 'es-AR',
      agentEmail: 'agent@example.com',
      agentDisplayName: 'Ana',
      agentLocale: 'es-AR',
      whenText: 'lunes 17:00',
    });
    expect(intent.payload.email).toMatchObject({
      to: 'agent@example.com',
      whenText: 'lunes 17:00',
      calendar: {
        viewingId: 'v1',
        startAtIso: '2026-06-08T17:00:00.000Z',
        endAtIso: '2026-06-08T17:30:00.000Z',
      },
    });
    expect(intent.payload.emailDelivery).toMatchObject({
      state: 'pending',
      idempotencyKey: 'viewing-request_v1',
    });
  });
});

describe('listingChatNoSlotsEscalation', () => {
  it('asks the owner to follow up when no slot is open', () => {
    const mail = listingChatNoSlotsEscalation({
      to: 'agent@example.com',
      agentDisplayName: 'Camila',
      agentLocale: 'es-AR',
      buyerName: null,
      inboxHref: 'https://example.com/es-AR/app/inbox/c1',
      listingLabel: 'Palermo loft',
    });
    expect(mail.to).toBe('agent@example.com');
    expect(mail.summaryText).toMatch(/no hay horarios de visita/i);
    expect(mail.summaryText).toContain('Palermo loft');
    expect(mail.buyerName).toBe('Un comprador');
    expect(mail.inboxHref).toContain('/app/inbox/c1');
  });
});
