import { describe, it, expect } from 'vitest';
import { cardinalPt, spellIntegersInTextPt } from '../src/number-to-words-pt';

describe('cardinalPt', () => {
  it('spells units and teens', () => {
    expect(cardinalPt(0)).toBe('zero');
    expect(cardinalPt(1)).toBe('um');
    expect(cardinalPt(2)).toBe('dois');
    expect(cardinalPt(3)).toBe('três');
    expect(cardinalPt(15)).toBe('quinze');
    expect(cardinalPt(16)).toBe('dezesseis');
  });

  it('spells tens with "e"', () => {
    expect(cardinalPt(20)).toBe('vinte');
    expect(cardinalPt(21)).toBe('vinte e um');
    expect(cardinalPt(45)).toBe('quarenta e cinco');
    expect(cardinalPt(68)).toBe('sessenta e oito');
    expect(cardinalPt(72)).toBe('setenta e dois');
  });

  it('distinguishes cem from cento and spells hundreds', () => {
    expect(cardinalPt(100)).toBe('cem');
    expect(cardinalPt(110)).toBe('cento e dez');
    expect(cardinalPt(195)).toBe('cento e noventa e cinco');
    expect(cardinalPt(220)).toBe('duzentos e vinte');
    expect(cardinalPt(500)).toBe('quinhentos');
    expect(cardinalPt(600)).toBe('seiscentos');
  });

  it('applies the "e" rule joining thousands to a round/low last group', () => {
    expect(cardinalPt(1200)).toBe('mil e duzentos');
    expect(cardinalPt(1700)).toBe('mil e setecentos');
    expect(cardinalPt(2500)).toBe('dois mil e quinhentos');
    expect(cardinalPt(4800)).toBe('quatro mil e oitocentos');
    expect(cardinalPt(1001)).toBe('mil e um');
    // last group neither <100 nor a round hundred → no leading "e"
    expect(cardinalPt(1234)).toBe('mil duzentos e trinta e quatro');
  });

  it('spells thousands groups', () => {
    expect(cardinalPt(100000)).toBe('cem mil');
    expect(cardinalPt(320000)).toBe('trezentos e vinte mil');
    expect(cardinalPt(540000)).toBe('quinhentos e quarenta mil');
    expect(cardinalPt(850000)).toBe('oitocentos e cinquenta mil');
    expect(cardinalPt(195000)).toBe('cento e noventa e cinco mil');
  });

  it('spells millions with the "e" before a round thousands group', () => {
    expect(cardinalPt(1_000_000)).toBe('um milhão');
    expect(cardinalPt(2_000_000)).toBe('dois milhões');
    expect(cardinalPt(24_500_000)).toBe('vinte e quatro milhões e quinhentos mil');
    expect(cardinalPt(1_000_000_000)).toBe('um bilhão');
  });
});

describe('spellIntegersInTextPt', () => {
  it('spells a street number inside an address', () => {
    expect(spellIntegersInTextPt('Honduras 4800')).toBe(
      'Honduras quatro mil e oitocentos',
    );
    expect(spellIntegersInTextPt('Avenida Callao 1200')).toBe(
      'Avenida Callao mil e duzentos',
    );
  });

  it('leaves a digit glued to a letter untouched', () => {
    expect(spellIntegersInTextPt('Piso 2A')).toBe('Piso 2A');
  });
});
