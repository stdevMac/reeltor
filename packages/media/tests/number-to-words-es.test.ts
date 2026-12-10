import { describe, it, expect } from 'vitest';
import {
  cardinalEs,
  spellIntegersInText,
} from '../src/number-to-words-es';

describe('cardinalEs', () => {
  it('spells units and teens', () => {
    expect(cardinalEs(0)).toBe('cero');
    expect(cardinalEs(1)).toBe('uno');
    expect(cardinalEs(2)).toBe('dos');
    expect(cardinalEs(8)).toBe('ocho');
    expect(cardinalEs(15)).toBe('quince');
    expect(cardinalEs(16)).toBe('dieciséis');
    expect(cardinalEs(19)).toBe('diecinueve');
  });

  it('spells the twenties with their accents', () => {
    expect(cardinalEs(20)).toBe('veinte');
    expect(cardinalEs(21)).toBe('veintiuno');
    expect(cardinalEs(22)).toBe('veintidós');
    expect(cardinalEs(23)).toBe('veintitrés');
    expect(cardinalEs(26)).toBe('veintiséis');
    expect(cardinalEs(29)).toBe('veintinueve');
  });

  it('spells tens with "y"', () => {
    expect(cardinalEs(30)).toBe('treinta');
    expect(cardinalEs(31)).toBe('treinta y uno');
    expect(cardinalEs(68)).toBe('sesenta y ocho');
    expect(cardinalEs(99)).toBe('noventa y nueve');
  });

  it('distinguishes cien from ciento', () => {
    expect(cardinalEs(100)).toBe('cien');
    expect(cardinalEs(101)).toBe('ciento uno');
    expect(cardinalEs(123)).toBe('ciento veintitrés');
    expect(cardinalEs(150)).toBe('ciento cincuenta');
  });

  it('spells the hundreds', () => {
    expect(cardinalEs(200)).toBe('doscientos');
    expect(cardinalEs(500)).toBe('quinientos');
    expect(cardinalEs(700)).toBe('setecientos');
    expect(cardinalEs(800)).toBe('ochocientos');
    expect(cardinalEs(999)).toBe('novecientos noventa y nueve');
  });

  it('spells thousands', () => {
    expect(cardinalEs(1000)).toBe('mil');
    expect(cardinalEs(2000)).toBe('dos mil');
    expect(cardinalEs(4800)).toBe('cuatro mil ochocientos');
    expect(cardinalEs(21000)).toBe('veintiún mil');
    expect(cardinalEs(100000)).toBe('cien mil');
    expect(cardinalEs(200000)).toBe('doscientos mil');
    expect(cardinalEs(500000)).toBe('quinientos mil');
  });

  it('spells millions', () => {
    expect(cardinalEs(1_000_000)).toBe('un millón');
    expect(cardinalEs(2_000_000)).toBe('dos millones');
    expect(cardinalEs(21_000_000)).toBe('veintiún millones');
    expect(cardinalEs(24_000_000)).toBe('veinticuatro millones');
    expect(cardinalEs(24_500_000)).toBe('veinticuatro millones quinientos mil');
    expect(cardinalEs(1_200_000)).toBe('un millón doscientos mil');
    expect(cardinalEs(1_000_000_000)).toBe('mil millones');
  });

  it('apocopates a trailing one before a masculine noun', () => {
    expect(cardinalEs(1, { apocope: true })).toBe('un');
    expect(cardinalEs(21, { apocope: true })).toBe('veintiún');
    expect(cardinalEs(31, { apocope: true })).toBe('treinta y un');
    // Apocope does not touch hundreds or exact hundreds.
    expect(cardinalEs(100, { apocope: true })).toBe('cien');
    expect(cardinalEs(200, { apocope: true })).toBe('doscientos');
  });
});

describe('spellIntegersInText', () => {
  it('spells a street number inside an address', () => {
    expect(spellIntegersInText('Honduras 4800')).toBe(
      'Honduras cuatro mil ochocientos',
    );
  });

  it('leaves text with no numbers untouched', () => {
    expect(spellIntegersInText('Palermo Soho')).toBe('Palermo Soho');
  });

  it('leaves a digit glued to a letter (unit code) untouched', () => {
    expect(spellIntegersInText('Piso 2A')).toBe('Piso 2A');
  });

  it('spells multiple standalone numbers', () => {
    expect(spellIntegersInText('Av 9 de Julio 100')).toBe(
      'Av nueve de Julio cien',
    );
  });
});
