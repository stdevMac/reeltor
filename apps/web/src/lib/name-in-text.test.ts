import { describe, expect, it } from 'vitest';
import { introducedName } from './name-in-text';

describe('introducedName', () => {
  it.each([
    ['Hola, soy Ana, mi número es 11 5555 4444', 'Ana'],
    ['soy Ana mi número es 11 5555 4444', 'Ana'],
    ['Soy Ana 11 5555 4444', 'Ana'],
    ['Soy Ana de Rosario', 'Ana'],
    ['soy Juan Pérez y quiero visitarlo', 'Juan Pérez'],
    ["I'm Ana", 'Ana'],
    ['Hi, I’m Ana Smith. Call me', 'Ana Smith'],
    ['I am Ana and my number is 305 555 1234', 'Ana'],
    ['me llamo ana', 'Ana'],
    ['ME LLAMO ANA', 'Ana'],
    ['Me llamo Ana García, tel 11 5555 4444', 'Ana García'],
    ['my name is Ian, 305 555 1234', 'Ian'],
    ["my name's Mary-Jane O'Neil", "Mary-Jane O'Neil"],
    ['Meu nome é João', 'João'],
    ['meu nome e ana', 'Ana'],
    ['Oi, sou a Ana', 'Ana'],
    ['Sou o João e quero visitar', 'João'],
    ['Soy inversor. Me llamo Ana.', 'Ana'],
    ['hola me llamo juan sigue disponible? 1155554444', 'Juan'],
    ['my name is john can i visit', 'John'],
    ['me llamo ana garcía', 'Ana García'],
    ['me llamo ana garcía, tel 11 5555 4444', 'Ana García'],
    ['my name is john smith 305 555 1234', 'John Smith'],
    ['ME LLAMO JUAN SIGUE DISPONIBLE?', 'Juan'],
    ['meu nome é joão ainda está disponível?', 'João'],
  ])('%s', (text, name) => {
    expect(introducedName(text)).toBe(name);
  });

  it.each([
    'soy inversor',
    'Soy Inversor',
    'soy de Rosario',
    'Soy De Rosario',
    'soy ana',
    'SOY ANA',
    'no soy Ana',
    'Soy el marido de Ana',
    "I'm interested",
    "I'm Interested in this",
    "I'm Canadian",
    "I'm Dubai based",
    "I'm Ana's husband",
    'I am in Miami',
    'sou de São Paulo',
    'Sou Corretora',
    'sou a dona',
    'me llamo la atención el precio',
    'me llamo mucho la atención',
    'me llamó Ana ayer',
    'me llamo Ana ayer',
    'me llamó ana ayer',
    'my name is on the list',
    'my name is not important',
    'llamame al 11 5555 4444',
    'Ana 11 5555 4444',
  ])('no name in: %s', (text) => {
    expect(introducedName(text)).toBeNull();
  });
});
