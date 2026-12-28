import { createTranslator } from 'next-intl';
import { expect, it } from 'vitest';
import es from '../../../../packages/i18n/src/messages/es-AR.json';
import { leadEventText } from './lead-event-text';

const t = createTranslator({ locale: 'es-AR', messages: es, namespace: 'leads' }) as unknown as Parameters<
  typeof leadEventText
>[1];
const text = (kind: string, data = {}, body: string | null = null, source = 'system') =>
  leadEventText({ kind, data, body, source } as never, t, new Map([['u1', 'Ana']]));

it('says every system entry in the language of the agent', () => {
  expect(text('woken', { reason: 'reply' }, 'reply')).toBe('Activo otra vez');
  expect(text('merge', { role: 'survivor' }, 'Merged a duplicate')).toBe('Se unió un lead duplicado a este');
  expect(text('assignment', { toUserId: 'u1' })).toBe('Asignado a Ana');
  expect(text('assignment', { toUserId: 'u1', skipped: true })).toContain('No se pudo asignar a Ana');
  expect(text('assignment', { toUserId: 'gone' })).toBe('Asignado a otro agente');
  expect(text('stage_change', { from: 'new', to: 'offer' }, 'Taken over')).toBe(
    `Etapa: ${es.leads.stage.new} → ${es.leads.stage.offer}`,
  );
});

it('keeps the words a person or the assistant wrote', () => {
  expect(text('note', {}, 'Llamar el lunes', 'agent')).toBe('Llamar el lunes');
  expect(text('stage_change', { from: 'new', to: 'lost' }, 'Compró otro', 'agent')).toContain('Compró otro');
});
