import { describe, expect, it } from 'vitest';
import { validateCustomPrompt } from '../src/lib/touchup-prompt-guard';

describe('validateCustomPrompt', () => {
  it('accepts a normal styling prompt', () => {
    expect(validateCustomPrompt('warmer lighting, golden hour feel')).toEqual({ ok: true });
  });
  it('rejects > 300 chars', () => {
    expect(validateCustomPrompt('x'.repeat(301))).toEqual({ ok: false, reason: 'too_long' });
  });
  it('rejects control characters', () => {
    expect(validateCustomPrompt('hello\u0000world')).toEqual({ ok: false, reason: 'invalid_chars' });
  });
  it.each([
    'remove the crack in the wall',
    'erase the stain on the ceiling',
    'hide the damage near the window',
    'sacá la grieta de la pared',
    'eliminar la mancha de humedad',
    'remover a rachadura da parede',
    'esconder o mofo do banheiro',
    'add a room next to the kitchen',
    'agregar una habitación',
    // es-AR voseo imperatives — the dominant command form; these used to slip
    // past the ASCII \w-based guard.
    'eliminá la grieta de la pared',
    'borrá la mancha del techo',
    'ocultá el daño de la ventana',
    'disfrazá la humedad del baño',
    'tapá la rajadura',
    'apagá la mancha de moho',
    'agregá un ambiente al lado de la cocina',
    'construí un balcón',
  ])('rejects misleading edit: %s', (p) => {
    expect(validateCustomPrompt(p)).toEqual({ ok: false, reason: 'misleading_edit' });
  });
  it('does not false-positive on harmless mentions', () => {
    expect(validateCustomPrompt('make the white wall pop')).toEqual({ ok: true });
  });
});
