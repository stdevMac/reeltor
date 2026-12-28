import { buildEscalationEmail } from '@reeltor/storage-notify/notify';
import { describe, expect, it } from 'vitest';
import { AGENT_NOTICES } from '../src/messaging/engine';
import {
  emailWithAdditions,
  escalationEmail,
  formatFollowUp,
  type AlertEmail,
} from '../src/messaging/formatter';

const LOCALES = ['en', 'es-AR', 'pt-BR'] as const;
type Locale = (typeof LOCALES)[number];

const question = { ownWords: '¿Aceptan mascotas?', text: '¿Aceptan mascotas?' };
const photo = { ownWords: '', text: 'A kitchen with a red wall' };
const captioned = { ownWords: '¿Es esta?', text: '¿Es esta?\n[attachment: A red kitchen]' };
const file = { ownWords: '', text: '[document: recibo.pdf]' };
const wordless = { ownWords: '', text: '[image]' };
const messages = [question, photo, captioned, file, wordless];

const followUp = (waitingFor: Parameters<typeof formatFollowUp>[0]['waitingFor']) => (agentLocale: Locale) =>
  formatFollowUp({
    buyer: 'Ana',
    messages,
    waitingFor,
    agentLocale,
    replyToken: 'A3F',
    conversationId: 'c1',
    appUrl: 'https://app.test',
  }).email;

/** Every alert about a buyer that may have to go by email. */
const ALERTS: Record<string, (locale: Locale) => AlertEmail> = {
  escalation: (agentLocale) =>
    escalationEmail({ messages, agentLocale, systemNote: 'Suggested reply: Sí' }),
  'escalation, only a file': (agentLocale) => escalationEmail({ messages: [file], agentLocale }),
  'held, with additions': (agentLocale) =>
    emailWithAdditions(escalationEmail({ messages: [question], agentLocale }), [captioned], agentLocale),
  'held by an older version': (agentLocale) =>
    emailWithAdditions(undefined, [captioned], agentLocale),
  reminder: () => ({ said: null, note: null }),
  'we failed': (agentLocale) => ({ said: null, note: AGENT_NOTICES[agentLocale].buyerFailed('+549') }),
  'added while waiting': followUp('answer'),
  'added to a draft': followUp('approval'),
  'wrote with the AI off': followUp('nothing'),
  'came back': followUp('optedOut'),
};

describe.each(LOCALES)('an alert as an email, %s', (locale) => {
  it.each(Object.entries(ALERTS))('%s', (_name, alert) => {
    const { html } = buildEscalationEmail({
      to: 'a@test.local',
      agentDisplayName: '',
      agentLocale: locale,
      buyerName: 'Ana',
      ...alert(locale),
      inboxHref: 'https://app.test/inbox',
    });
    const text = html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');
    expect(text).toContain('Ana');
    expect(text).not.toMatch(
      /repl(y|ies) (here|ok|with)|your reply|respond[eé](?!r)|responda|tu respuesta con|sua resposta com|tell them|le digo|que respondo|OK|\/(take|handback)|#A3F/i,
    );
    const quoted = /<blockquote[^>]*>([\s\S]*?)<\/blockquote>/.exec(html)?.[1];
    expect(/what they said|lo que dijo|o que disse/.test(text)).toBe(quoted !== undefined);
    // Take away what Ana wrote, and nothing is left.
    const rest = (quoted ?? '').replace(question.ownWords, '').replace(captioned.ownWords, '');
    expect(rest.trim()).toBe('');
  });

  it('names what they attached', () => {
    const word = { en: 'Attachment', 'es-AR': 'Adjunto', 'pt-BR': 'Anexo' }[locale];
    expect(escalationEmail({ messages, agentLocale: locale }).note?.split('\n')).toEqual([
      `${word}: A kitchen with a red wall`,
      `${word}: A red kitchen`,
      `${word}: recibo.pdf`,
      word,
    ]);
  });
});
