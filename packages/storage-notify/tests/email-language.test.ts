import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  __emailResetForTests,
  __setEmailTransportForTests,
  type EmailMessage,
} from '../src/email';
import * as mail from '../src/notify';

const sent: EmailMessage[] = [];
beforeAll(() => {
  __setEmailTransportForTests({
    provider: 'log',
    send: async (message: EmailMessage) => {
      sent.push(message);
      return { sent: true, provider: 'log' };
    },
  } as never);
});
afterAll(() => __emailResetForTests());

const to = 'agente@example.com';
const url = 'https://example.com/x';
const startAt = new Date('2026-07-01T15:00:00Z');

/** Every email of this package, without any of its optional values. */
const EMAILS: Record<
  string,
  (locale: 'es-AR' | 'pt-BR', buyerName: string | null) => unknown
> = {
  signIn: (locale) => mail.sendAuthMagicLinkEmail({ to, url, locale }),
  marketing: (locale) =>
    mail.notifyMarketingPostReminder({ to, locale, postLabel: '1', marketingHref: url }),
  invitation: (locale) =>
    mail.notifyInvitation({ to, orgName: 'Sur', inviterName: null, role: 'viewer', joinUrl: url, locale }),
  videoReady: (locale) =>
    mail.notifyVideoReady({ to, address: 'Mitre 1', videoId: '1', locale, musicOmitted: true }),
  videoFailed: (locale) =>
    mail.notifyVideoFailed({ to, address: 'Mitre 1', videoId: '1', reason: 'boom', locale }),
  leadArrived: (locale, buyerName) =>
    mail.notifyLeadArrived({
      to, agentDisplayName: '', agentLocale: locale, buyerName: buyerName ?? '', bodyPreview: '', threadHref: url,
    }),
  escalation: (locale, buyerName) =>
    mail.notifyEscalation({
      to, agentDisplayName: '', agentLocale: locale, buyerName, said: null, inboxHref: url,
    }),
  'escalation, with a note': (locale, buyerName) =>
    mail.notifyEscalation({
      to, agentDisplayName: '', agentLocale: locale, buyerName, said: null, note: 'Nota.', inboxHref: url,
    }),
  'escalation, with a question': (locale, buyerName) =>
    mail.notifyEscalation({
      to, agentDisplayName: '', agentLocale: locale, buyerName, said: '¿Precio?', inboxHref: url,
    }),
  viewingRequested: (locale, buyerName) =>
    mail.sendViewingRequestEmail({
      to, agentDisplayName: 'there', agentLocale: locale, buyerName, whenText: '1/7', listingLabel: null, inboxHref: url,
    }),
  viewingCancelled: (locale, buyerName) =>
    mail.sendViewingRequestEmail({
      to, agentDisplayName: 'there', agentLocale: locale, buyerName, whenText: '1/7', listingLabel: null, inboxHref: url, cancelled: true,
    }),
  ...Object.fromEntries(
    (['request', 'reminder', 'outcome', 'buyer_not_told'] as const).map((kind) => [
      `notice ${kind}`,
      (locale: 'es-AR' | 'pt-BR', buyerName: string | null) =>
        mail.notifyViewingNotice({
          kind, to, agentName: null, locale, timezone: null, buyerName, listingLabel: null, startAt, appUrl: 'https://example.com',
        }),
    ]),
  ),
  firstLead: (locale, buyerName) => mail.notifyFirstLead({ to, buyerName, locale }),
  welcome: (locale) => mail.notifyWelcome({ to, locale }),
  importFailed: (locale) => mail.notifyImportFailed({ to, locale }),
};

const ENGLISH =
  /\b(the|your|you|and|for|with|is|are|was|of|to|buyer|someone|there|listing|property|message|viewing|open|hi|null|undefined)\b/i;

describe.each(['es-AR', 'pt-BR'] as const)('emails in %s', (locale) => {
  it.each(Object.keys(EMAILS))('%s has no English in it', async (name) => {
    // "Buyer" is what the web chat stores for a phone without a name.
    for (const buyerName of [null, '  ', 'Buyer']) {
      sent.length = 0;
      await EMAILS[name]!(locale, buyerName);
      expect(sent).toHaveLength(1);
      const words = `${sent[0]!.subject}\n${sent[0]!.text}`.replace(/https?:\S+/g, '');
      expect(words).not.toMatch(ENGLISH);
      expect(words).not.toMatch(/ {2}|\( *\)/);
    }
  });

  it.each([
    ['create a video', mail.renderCreateFirstVideo],
    ['connect WhatsApp', mail.renderConnectWhatsapp],
  ])('the nudge to %s has no English in it', (_name, build) => {
    const { subject, html } = build({ userId: '1', locale, appUrl: 'https://example.com' });
    expect(`${subject}\n${html.replace(/<[^>]*>/g, ' ')}`.replace(/https?:\S+/g, '')).not.toMatch(ENGLISH);
  });

  it('names the buyer when the name is known', async () => {
    for (const name of [
      'leadArrived', 'escalation', 'viewingRequested', 'viewingCancelled',
      'notice request', 'notice reminder', 'notice outcome', 'notice buyer_not_told', 'firstLead',
    ]) {
      sent.length = 0;
      await EMAILS[name]!(locale, 'Ana Paz');
      expect(sent[0]!.text, name).toContain('Ana Paz');
    }
  });
});
