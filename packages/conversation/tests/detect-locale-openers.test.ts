import { describe, expect, it } from 'vitest';
import en from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import es from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import pt from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };
import { detectLocale } from '../src/detect-locale';

/** Every question the chat offers as a button. */
function quickPrompts(node: unknown): string[] {
  if (!node || typeof node !== 'object') return [];
  return Object.entries(node).flatMap(([key, value]) =>
    key === 'quickPrompts' && Array.isArray(value) ? value : quickPrompts(value),
  );
}

const OPENERS = {
  es: [
    ...quickPrompts(es),
    '¿Puedo agendar una visita?',
    'Quiero agendar una visita',
    '¿Cuál es el valor de las expensas?',
    'Hola, ¿sigue disponible?',
    '¿Se puede visitar mañana?',
    '¿Tiene cochera?',
    'quiero una visita',
  ],
  pt: [
    ...quickPrompts(pt),
    'Quero agendar uma visita',
    'tem visita amanha?',
    'Qual o valor do aluguel?',
    'Aceita pets? Não vi no anúncio',
    'Oi, posso visitar hoje?',
    'quanto custa o condominio?',
  ],
  en: [
    ...quickPrompts(en),
    'Can I visit tomorrow?',
    'Is it still available?',
    'How much is the rent?',
    'Is parking included?',
  ],
} as const;

const cases = Object.entries(OPENERS).flatMap(([locale, texts]) =>
  texts.map((text) => [locale as keyof typeof OPENERS, text] as const),
);

describe('the first message of a chat', () => {
  it('includes the offered questions', () => {
    for (const catalog of [en, es, pt]) expect(quickPrompts(catalog).length).toBeGreaterThan(2);
  });

  it.each(cases)('%s: "%s"', (locale, text) => {
    expect(detectLocale(text)).toBe(locale);
    expect(detectLocale(text, { conversationLocale: locale })).toBe(locale);
  });
});
