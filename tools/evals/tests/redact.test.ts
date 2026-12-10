import { describe, expect, it } from 'vitest';
import { createRedactor } from '../src/redact';

describe('createRedactor', () => {
  it('replaces buyer names consistently within a session', () => {
    const r = createRedactor({ names: ['María González', 'Juan'] });
    expect(r.redact('Hola, soy María González')).toBe('Hola, soy BUYER_1');
    expect(r.redact('María González dijo que Juan viene')).toBe('BUYER_1 dijo que BUYER_2 viene');
  });

  it('strips phone numbers in common AR/BR/intl formats', () => {
    const r = createRedactor({ names: [] });
    expect(r.redact('llamame al +54 9 11 5555-4444')).toBe('llamame al [PHONE]');
    expect(r.redact('meu zap é (11) 98888-7777')).toBe('meu zap é [PHONE]');
    expect(r.redact('5491155554444@s.whatsapp.net')).toBe('[PHONE]@s.whatsapp.net');
  });

  it('strips emails', () => {
    const r = createRedactor({ names: [] });
    expect(r.redact('escribime a juan.perez@gmail.com')).toBe('escribime a [EMAIL]');
  });

  it('leaves listing facts alone', () => {
    const r = createRedactor({ names: [] });
    expect(r.redact('expensas $546.000, 3 ambientes, 78 m²')).toBe(
      'expensas $546.000, 3 ambientes, 78 m²',
    );
  });

  it('does not corrupt words containing a lowercase name as substring', () => {
    const r = createRedactor({ names: ['ana'] });
    expect(r.redact('la ventana de ana')).toBe('la ventana de BUYER_1');
  });

  it('escapes regex metacharacters in names', () => {
    const r = createRedactor({ names: ['Juan (J.P.)'] });
    expect(r.redact('habló Juan (J.P.) ayer')).toBe('habló BUYER_1 ayer');
  });
});
