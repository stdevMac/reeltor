import { expect, it } from 'vitest';
import { noteTime } from '../src/messaging/composition';

it("stamps a note with the agent's clock", () => {
  const at = new Date('2026-03-15T01:30:00Z');
  expect(noteTime(at, 'America/Argentina/Buenos_Aires')).toBe('2026-03-14 22:30');
  expect(noteTime(at, null)).toBe('2026-03-15 01:30 UTC');
  expect(noteTime(at, 'Not/AZone')).toBe('2026-03-15 01:30 UTC');
});
