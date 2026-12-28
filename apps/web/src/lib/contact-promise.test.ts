import { describe, expect, it } from 'vitest';
import { getMessages, locales } from '@reeltor/i18n';
import { MSG } from '@reeltor/scheduling';
import { promisesContact } from './contact-promise';

describe('promisesContact', () => {
  it('knows our own promises in every language', () => {
    for (const locale of locales) {
      const { ai } = getMessages(locale);
      for (const text of [ai.webEscalatedAck, ai.webContactAck, ai.webEscalatedAckAiOff, ai.webContactAckAiOff, ai.escalationHolding]) {
        expect(promisesContact(text.replace('{agent}', 'Ana')), text).toBe(true);
      }
    }
    for (const texts of Object.values(MSG)) expect(promisesContact(texts.noSlots)).toBe(true);
  });

  it.each([
    'Ana will get back to you today.',
    "I don't have that detail. I'll have Ana contact you.",
    'The agent is going to call you.',
    'Someone will be in touch shortly.',
    'Ana te va a responder en breve.',
    'El agente se va a comunicar con vos.',
    'Le paso tu consulta a Ana para que te llame.',
    'Te contactará el agente.',
    'O corretor vai te ligar.',
    'O corretor entrará em contato.',
  ])('%s', (text) => {
    expect(promisesContact(text)).toBe(true);
  });

  it.each([
    'The apartment has 3 bedrooms and costs USD 200,000.',
    'You can call the building manager for parking.',
    'You will love the message board in the lobby.',
    'Tiene 3 ambientes. ¿Querés coordinar una visita?',
    'El precio es USD 200.000. ¿Te respondo algo más?',
    'O apartamento tem 3 quartos. Quer agendar uma visita?',
    'Aceita animais, sim.',
  ])('no promise in: %s', (text) => {
    expect(promisesContact(text)).toBe(false);
  });
});
