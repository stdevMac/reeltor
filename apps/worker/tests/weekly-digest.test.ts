import { describe, expect, it, vi } from 'vitest';
import {
  formatWeeklyDigest,
  hasWeeklyContent,
  localWeekStart,
  runWeeklyDigest,
  type WeeklyDigestDeps,
} from '../src/weekly-digest.js';

const BA = 'America/Argentina/Buenos_Aires';
// 2026-07-27 is a Monday. 12:00Z == 09:00 BA == WEEKLY_DIGEST_HOUR.
const MONDAY_AT_HOUR = new Date('2026-07-27T12:00:00Z');
const MONDAY_OFF_HOUR = new Date('2026-07-27T20:00:00Z'); // 17:00 BA
const TUESDAY_AT_HOUR = new Date('2026-07-28T12:00:00Z');

const STATS = { enquiries: 8, resolvedWithoutAgent: 6, answeredOffHours: 41, viewingsBooked: 3 };

function deps(over: Partial<WeeklyDigestDeps> = {}): WeeklyDigestDeps {
  return {
    now: () => MONDAY_AT_HOUR,
    listAgents: vi.fn(async () => [
      { userId: 'u1', locale: 'es-AR', timezone: BA, personalWhatsappE164: '+5491122223333' },
    ]),
    getStats: vi.fn(async () => STATS),
    claimDigestSend: vi.fn(async () => true),
    releaseDigestSend: vi.fn(async () => {}),
    publishAgentMessage: vi.fn(async () => 1),
    ...over,
  };
}

describe('localWeekStart', () => {
  it('is the agent-local Monday for any day of that week', () => {
    expect(localWeekStart(new Date('2026-07-30T12:00:00Z'), BA)).toBe('2026-07-27');
    expect(localWeekStart(MONDAY_AT_HOUR, BA)).toBe('2026-07-27');
  });
});

describe('hasWeeklyContent', () => {
  it('is the silence rule: an empty week is never sent', () => {
    expect(hasWeeklyContent({ enquiries: 0, resolvedWithoutAgent: 0, answeredOffHours: 0, viewingsBooked: 0 })).toBe(false);
    expect(hasWeeklyContent(STATS)).toBe(true);
  });
});

describe('formatWeeklyDigest', () => {
  it('renders the four numbers in es-AR voseo', () => {
    const text = formatWeeklyDigest({ locale: 'es-AR', stats: STATS });
    expect(text).toContain('8');
    expect(text).toContain('75%');
    expect(text).toContain('41');
    expect(text).toContain('3');
    expect(text).not.toContain('tienes');
  });
  it('falls back to en for an unknown locale', () => {
    expect(formatWeeklyDigest({ locale: 'fr', stats: STATS })).toContain('75%');
  });
});

describe('runWeeklyDigest', () => {
  it('sends on the agent-local Monday at the digest hour', async () => {
    const d = deps();
    expect(await runWeeklyDigest(d)).toEqual({ sent: 1, skipped: 0 });
    expect(d.publishAgentMessage).toHaveBeenCalledOnce();
  });

  it('does nothing on another weekday or another hour', async () => {
    for (const now of [TUESDAY_AT_HOUR, MONDAY_OFF_HOUR]) {
      const d = deps({ now: () => now });
      expect(await runWeeklyDigest(d)).toEqual({ sent: 0, skipped: 0 });
      expect(d.publishAgentMessage).not.toHaveBeenCalled();
    }
  });

  it('sends nothing and never burns the slot on an empty week', async () => {
    const d = deps({
      getStats: vi.fn(async () => ({ enquiries: 0, resolvedWithoutAgent: 0, answeredOffHours: 0, viewingsBooked: 0 })),
    });
    expect(await runWeeklyDigest(d)).toEqual({ sent: 0, skipped: 1 });
    expect(d.claimDigestSend).not.toHaveBeenCalled();
  });

  it('releases the slot when nobody received the publish', async () => {
    const d = deps({ publishAgentMessage: vi.fn(async () => 0) });
    expect(await runWeeklyDigest(d)).toEqual({ sent: 0, skipped: 1 });
    expect(d.releaseDigestSend).toHaveBeenCalledWith('u1', '2026-07-27');
  });
});
