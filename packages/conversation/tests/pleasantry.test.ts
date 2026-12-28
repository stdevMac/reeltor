import { expect, it } from 'vitest';
import { isPleasantry } from '../src/handler';

it.each(['Hola', 'ok, gracias!', 'Good morning', 'Buenos días', 'perfect', 'Thank you 🙏', 'Bom dia!', ''])(
  '%j asks for nothing',
  (text) => expect(isPleasantry(text)).toBe(true),
);

it.each(['Hola?', 'perfect, and the pool', 'gracias, tiene cochera', '2'])('%j does', (text) =>
  expect(isPleasantry(text)).toBe(false));

it('answers at once on a message written to be slow', () => {
  const started = performance.now();
  expect(isPleasantry(`${'perfect '.repeat(20_000)}x`)).toBe(false);
  expect(performance.now() - started).toBeLessThan(1_000);
});
