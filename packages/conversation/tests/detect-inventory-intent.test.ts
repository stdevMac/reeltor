import { describe, expect, it } from 'vitest';
import { detectInventoryIntent } from '../src/detect-inventory-intent';

describe('detectInventoryIntent', () => {
  const fires = [
    // es-AR
    'tenés algo más barato?',
    'qué otras propiedades tenés?',
    'tenes otra cosa en Palermo?',
    'mostrame más opciones',
    'no me gusta, tenés algo de 2 ambientes?',
    // pt-BR
    'tem algo mais barato?',
    'quais outros imóveis você tem?',
    'tem outras opções?',
    // en
    'do you have anything cheaper?',
    'what else do you have?',
    'any other listings?',
    'show me more options',
  ];
  for (const text of fires) {
    it(`fires on "${text}"`, () => {
      expect(detectInventoryIntent(text)).toBe(true);
    });
  }

  const quiet = [
    'cuánto sale?',
    'tiene cochera?',
    'me pasás las expensas?',
    'quanto custa o condomínio?',
    'how much is the HOA?',
    'can I visit on Saturday?',
    'quiero hablar con un humano',
    // "otra" alone must not fire: it is a normal word in a question about THIS
    // listing ("de otra manera", "la otra habitación").
    'la otra habitación tiene ventana?',
  ];
  for (const text of quiet) {
    it(`stays quiet on "${text}"`, () => {
      expect(detectInventoryIntent(text)).toBe(false);
    });
  }
});
