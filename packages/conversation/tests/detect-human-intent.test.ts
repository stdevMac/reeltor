import { describe, it, expect } from 'vitest';
import { detectHumanIntent } from '../src/detect-human-intent';

describe('detectHumanIntent', () => {
  it('returns true for canonical ES phrases', () => {
    expect(detectHumanIntent('quiero hablar con una persona')).toBe(true);
    expect(detectHumanIntent('quiero hablar con alguien')).toBe(true);
    expect(detectHumanIntent('necesito hablar con alguien')).toBe(true);
    expect(detectHumanIntent('pasame el WhatsApp personal del agente')).toBe(true);
    expect(detectHumanIntent('Pasame el número personal del agente así hablo directo')).toBe(true);
    expect(detectHumanIntent('me pasás el número del agente? quiero llamarlo')).toBe(true);
  });

  it('returns true for canonical EN phrases', () => {
    expect(detectHumanIntent('talk to a human')).toBe(true);
    expect(detectHumanIntent('can i talk to a real person please')).toBe(true);
    expect(detectHumanIntent('i need a human')).toBe(true);
  });

  it('returns true for canonical PT phrases', () => {
    expect(detectHumanIntent('quero falar com uma pessoa')).toBe(true);
    expect(detectHumanIntent('quero falar com alguém')).toBe(true);
  });

  it('returns false for unrelated messages', () => {
    expect(detectHumanIntent('hola')).toBe(false);
    expect(detectHumanIntent('STOP')).toBe(false);
    expect(detectHumanIntent('cuánto cuesta')).toBe(false);
    expect(detectHumanIntent('la persona del lobby')).toBe(false);
    expect(detectHumanIntent('does the agent know the area well?')).toBe(false);
    expect(detectHumanIntent('')).toBe(false);
  });
});
