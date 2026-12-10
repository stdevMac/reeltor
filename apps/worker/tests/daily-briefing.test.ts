import { describe, it, expect } from 'vitest';
import { zonedParts, zonedDayStartUtc } from '../src/daily-briefing.js';

const BA = 'America/Argentina/Buenos_Aires'; // UTC-3, no DST

describe('zonedParts', () => {
  it('returns the local hour and local YYYY-MM-DD for the agent tz', () => {
    // 11:30Z == 08:30 in Buenos Aires (UTC-3)
    const now = new Date('2026-06-29T11:30:00Z');
    expect(zonedParts(now, BA)).toEqual({ dateStr: '2026-06-29', hour: 8 });
  });

  it('keeps the local date on the previous day when UTC has already rolled over', () => {
    // 02:00Z == 23:00 the PREVIOUS local day in Buenos Aires
    const now = new Date('2026-06-29T02:00:00Z');
    expect(zonedParts(now, BA)).toEqual({ dateStr: '2026-06-28', hour: 23 });
  });

  it('normalizes a 24 hour value to 0', () => {
    // exactly local midnight
    const now = new Date('2026-06-29T03:00:00Z'); // 00:00 BA
    expect(zonedParts(now, BA).hour).toBe(0);
  });
});

describe('zonedDayStartUtc', () => {
  it('returns the UTC instant of local midnight for the agent tz', () => {
    const now = new Date('2026-06-29T11:30:00Z'); // 08:30 BA, local day 2026-06-29
    // local midnight 2026-06-29T00:00 (UTC-3) == 2026-06-29T03:00:00Z
    expect(zonedDayStartUtc(now, BA).toISOString()).toBe('2026-06-29T03:00:00.000Z');
  });
});

import {
  formatBriefingMessage,
  hasBriefingContent,
  type BriefingContent,
} from '../src/daily-briefing.js';

const BA2 = 'America/Argentina/Buenos_Aires';

function content(over: Partial<BriefingContent> = {}): BriefingContent {
  return {
    todayViewings: [
      { startAtIso: '2026-06-29T18:00:00Z', buyerName: 'Lucía', listingLabel: 'Av. Cabildo 2000' },
    ],
    newLeads: 2,
    newMessages: 5,
    waitingOnYou: 0,
    ...over,
  };
}

describe('hasBriefingContent', () => {
  it('is false when there is nothing to report', () => {
    expect(
      hasBriefingContent({ todayViewings: [], newLeads: 0, newMessages: 0, waitingOnYou: 0 }),
    ).toBe(false);
  });
  it('is true when any bucket is non-empty', () => {
    expect(hasBriefingContent({ todayViewings: [], newLeads: 1, newMessages: 0, waitingOnYou: 0 })).toBe(true);
  });
});

describe('formatBriefingMessage', () => {
  it('renders the es-AR briefing in voseo with counts and a local-tz viewing time', () => {
    const text = formatBriefingMessage({ locale: 'es-AR', timezone: BA2, content: content() });
    expect(text).toContain('2 leads'); // overnight leads count
    expect(text).toContain('5'); // overnight messages count
    expect(text).toContain('Lucía');
    // 18:00Z == 15:00 in Buenos Aires (UTC-3)
    expect(text).toContain('15:00');
    // voseo, never tuteo ("tenés", not "tienes")
    expect(text).toContain('tenés');
    expect(text).not.toContain('tienes');
  });

  it('renders the English briefing and falls back to en for unknown locales', () => {
    const en = formatBriefingMessage({ locale: 'en', timezone: BA2, content: content() });
    expect(en).toContain('viewing');
    const unknown = formatBriefingMessage({ locale: 'fr', timezone: BA2, content: content() });
    expect(unknown).toContain('viewing'); // unknown → en
  });

  it('omits a bucket that is empty (no zero-count noise)', () => {
    const text = formatBriefingMessage({
      locale: 'en',
      timezone: BA2,
      content: { todayViewings: [], newLeads: 0, newMessages: 3, waitingOnYou: 0 },
    });
    expect(text).toContain('3'); // messages reported
    expect(text.toLowerCase()).not.toContain('viewing'); // no viewings line
    expect(text.toLowerCase()).not.toContain('lead'); // no leads line
  });
});

import { vi } from 'vitest';
import { runDailyBriefing, type BriefingDeps } from '../src/daily-briefing.js';

const UTCZONE = 'UTC';
// now = 08:00Z; with tz 'UTC' the local hour is 8 == default BRIEFING_HOUR.
const AT_HOUR = new Date('2026-06-29T08:00:00Z');
const OFF_HOUR = new Date('2026-06-29T03:00:00Z'); // local hour 3 != 8

function agent(over: Partial<BriefingDeps extends never ? never : { userId: string; locale: string | null; timezone: string; personalWhatsappE164: string }> = {}) {
  return { userId: 'u1', locale: 'es-AR', timezone: UTCZONE, personalWhatsappE164: '+5491122223333', ...over };
}

function baseDeps(over: Partial<BriefingDeps> = {}): BriefingDeps {
  return {
    now: () => AT_HOUR,
    listAgents: vi.fn(async () => [agent()]),
    getContent: vi.fn(async () => ({
      todayViewings: [{ startAtIso: '2026-06-29T18:00:00Z', buyerName: 'Ana', listingLabel: 'X' }],
      newLeads: 1,
      newMessages: 0,
      waitingOnYou: 0,
    })),
    claimBriefingSend: vi.fn(async () => true),
    releaseBriefingSend: vi.fn(async () => {}),
    // Default: 1 receiver (wa-runner subscribed) — a real delivery.
    publishAgentMessage: vi.fn(async () => 1),
    ...over,
  };
}

describe('runDailyBriefing', () => {
  it('publishes a formatted briefing when there is content at the local briefing hour', async () => {
    const deps = baseDeps();
    const res = await runDailyBriefing(deps);
    expect(deps.claimBriefingSend).toHaveBeenCalledWith('u1', '2026-06-29');
    expect(deps.publishAgentMessage).toHaveBeenCalledTimes(1);
    const [, text] = (deps.publishAgentMessage as any).mock.calls[0];
    expect(text).toContain('Ana');
    expect(res).toEqual({ sent: 1, skipped: 0 });
  });

  it('skips agents whose local hour is not the briefing hour (no content query, no claim)', async () => {
    const deps = baseDeps({ now: () => OFF_HOUR });
    const res = await runDailyBriefing(deps);
    expect(deps.getContent).not.toHaveBeenCalled();
    expect(deps.claimBriefingSend).not.toHaveBeenCalled();
    expect(deps.publishAgentMessage).not.toHaveBeenCalled();
    expect(res).toEqual({ sent: 0, skipped: 0 });
  });

  it('skips entirely (no claim, no send) when there is nothing to report', async () => {
    const deps = baseDeps({
      getContent: vi.fn(async () => ({ todayViewings: [], newLeads: 0, newMessages: 0, waitingOnYou: 0 })),
    });
    const res = await runDailyBriefing(deps);
    expect(deps.claimBriefingSend).not.toHaveBeenCalled(); // marker NOT burned on empty
    expect(deps.publishAgentMessage).not.toHaveBeenCalled();
    expect(res).toEqual({ sent: 0, skipped: 1 });
  });

  it('does not publish when the briefing was already sent today (idempotent)', async () => {
    const deps = baseDeps({ claimBriefingSend: vi.fn(async () => false) });
    const res = await runDailyBriefing(deps);
    expect(deps.claimBriefingSend).toHaveBeenCalledTimes(1);
    expect(deps.publishAgentMessage).not.toHaveBeenCalled();
    expect(res).toEqual({ sent: 0, skipped: 1 });
  });

  it('continues the sweep when one agent throws', async () => {
    const deps = baseDeps({
      listAgents: vi.fn(async () => [agent({ userId: 'u1' }), agent({ userId: 'u2' })]),
      publishAgentMessage: vi.fn(async (userId: string) => {
        if (userId === 'u1') throw new Error('redis down');
        return 1;
      }),
    });
    const res = await runDailyBriefing(deps);
    expect(deps.publishAgentMessage).toHaveBeenCalledTimes(2);
    expect(res.sent).toBe(1); // only u2 counted; u1's throw didn't strand u2
  });

  it('releases the once-per-day marker when publish reaches 0 receivers', async () => {
    // wa-runner mid-reconnect / down: redis PUBLISH returns 0. Without a
    // rollback the claim would burn the local-morning slot forever (the hourly
    // cron only matches hour === 8 once). No durable backlog — just unclaim.
    const deps = baseDeps({
      publishAgentMessage: vi.fn(async () => 0),
    });
    const res = await runDailyBriefing(deps);
    expect(deps.claimBriefingSend).toHaveBeenCalledWith('u1', '2026-06-29');
    expect(deps.publishAgentMessage).toHaveBeenCalledTimes(1);
    expect(deps.releaseBriefingSend).toHaveBeenCalledWith('u1', '2026-06-29');
    expect(res).toEqual({ sent: 0, skipped: 1 });
  });

  it('does NOT release the marker when at least one receiver got the publish', async () => {
    const deps = baseDeps({ publishAgentMessage: vi.fn(async () => 1) });
    const res = await runDailyBriefing(deps);
    expect(deps.releaseBriefingSend).not.toHaveBeenCalled();
    expect(res).toEqual({ sent: 1, skipped: 0 });
  });
});

describe('waiting threads in the briefing', () => {
  const base = { todayViewings: [], newLeads: 0, newMessages: 0, waitingOnYou: 0 };

  it('counts a waiting thread as content on its own', () => {
    expect(hasBriefingContent({ ...base, waitingOnYou: 2 })).toBe(true);
    expect(hasBriefingContent(base)).toBe(false);
  });

  it('puts the waiting line FIRST, above viewings', () => {
    const text = formatBriefingMessage({
      locale: 'es-AR',
      timezone: BA2,
      content: {
        ...base,
        waitingOnYou: 3,
        todayViewings: [
          { startAtIso: '2026-06-29T18:00:00Z', buyerName: 'Lucía', listingLabel: null },
        ],
      },
    });
    const lines = text.split('\n').filter((l) => l.trim().length > 0);
    expect(lines[1]).toContain('3');
    expect(text.indexOf('3 esperando')).toBeLessThan(text.indexOf('Lucía'));
  });

  it('keeps the waiting line out when nothing is waiting', () => {
    const text = formatBriefingMessage({
      locale: 'en',
      timezone: BA2,
      content: { ...base, newLeads: 1 },
    });
    expect(text.toLowerCase()).not.toContain('waiting');
  });
});
