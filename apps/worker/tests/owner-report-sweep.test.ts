import { describe, expect, it, vi } from 'vitest';
import {
  formatOwnerReportEmail,
  runOwnerReportSweep,
  type OwnerReportSweepDeps,
} from '../src/owner-report-sweep.js';

const BA = 'America/Argentina/Buenos_Aires';
// 2026-07-27 is a Monday. 12:00Z == 09:00 BA == OWNER_REPORT_HOUR.
const MONDAY = new Date('2026-07-27T12:00:00Z');
const TUESDAY = new Date('2026-07-28T12:00:00Z');

const STATS = {
  listingLabel: 'Thames 1450',
  views: 214,
  enquiries: 11,
  answeredByAssistant: 10,
  viewingsBooked: 3,
  periodLabel: '20 to 26 July',
};

function deps(over: Partial<OwnerReportSweepDeps> = {}): OwnerReportSweepDeps {
  return {
    now: () => MONDAY,
    runBudgetUsd: 1,
    listAgents: vi.fn(async () => [
      {
        userId: 'u1',
        email: 'agente@inmo.test',
        locale: 'es-AR',
        timezone: BA,
        agentName: 'Sofía Ruiz',
        listings: [{ listingId: 'l1', label: 'Thames 1450' }],
      },
    ]),
    loadStats: vi.fn(async () => STATS),
    claimReport: vi.fn(async () => true),
    saveCommentary: vi.fn(async () => {}),
    generateCommentary: vi.fn(async () => ({ commentary: 'Buena semana.', costUsd: 0.004 })),
    sendEmail: vi.fn(async () => ({ sent: true })),
    appUrl: 'https://example.com',
    ...over,
  };
}

describe('formatOwnerReportEmail', () => {
  it('brands the agent, frames it as forwardable and carries every number', () => {
    const mail = formatOwnerReportEmail({
      locale: 'es-AR',
      agentName: 'Sofía Ruiz',
      reports: [{ stats: STATS, commentary: 'Buena semana.' }],
    });
    expect(mail.bodyHtml).toContain('Sofía Ruiz');
    expect(mail.bodyHtml).toContain('214');
    expect(mail.bodyHtml).toContain('Buena semana.');
    expect(mail.bodyHtml).not.toMatch(/[–—]/);
  });

  it('still renders the numbers when commentary generation was skipped', () => {
    const mail = formatOwnerReportEmail({
      locale: 'en',
      agentName: 'Sofia',
      reports: [{ stats: STATS, commentary: null }],
    });
    expect(mail.bodyHtml).toContain('214');
  });
});

describe('runOwnerReportSweep', () => {
  it('generates and sends on the agent-local Monday', async () => {
    const d = deps();
    expect(await runOwnerReportSweep(d)).toEqual({ sent: 1, listings: 1, costUsd: 0.004 });
    expect(d.saveCommentary).toHaveBeenCalledWith('l1', '2026-07-27', 'Buena semana.', 0.004);
  });

  it('does nothing on any other weekday', async () => {
    const d = deps({ now: () => TUESDAY });
    expect(await runOwnerReportSweep(d)).toEqual({ sent: 0, listings: 0, costUsd: 0 });
    expect(d.generateCommentary).not.toHaveBeenCalled();
  });

  it('skips a listing whose week was already claimed', async () => {
    const d = deps({ claimReport: vi.fn(async () => false) });
    expect(await runOwnerReportSweep(d)).toEqual({ sent: 0, listings: 0, costUsd: 0 });
    expect(d.sendEmail).not.toHaveBeenCalled();
  });

  it('reports every listing with activity, however many are quiet', async () => {
    const quiet = { ...STATS, views: 0, enquiries: 0, viewingsBooked: 0 };
    const all = Array.from({ length: 24 }, (_, n) => ({ listingId: `l${n}`, label: `L${n}` }));
    const d = deps({
      listAgents: vi.fn(async () => [
        { userId: 'u1', email: 'a@b.test', locale: 'en', timezone: BA, agentName: 'A', listings: all },
      ]),
      loadStats: vi.fn(async (_user: string, l: { listingId: string }) =>
        Number(l.listingId.slice(1)) < 12 ? quiet : STATS,
      ),
    });
    expect(await runOwnerReportSweep(d)).toMatchObject({ sent: 1, listings: 12 });
    expect(d.generateCommentary).toHaveBeenCalledTimes(10);
  });

  it('stops paying for commentary once the run budget is spent, and still sends', async () => {
    const d = deps({
      runBudgetUsd: 0.003,
      generateCommentary: vi.fn(async () => ({ commentary: 'x', costUsd: 0.004 })),
      listAgents: vi.fn(async () => [
        {
          userId: 'u1',
          email: 'a@b.test',
          locale: 'en',
          timezone: BA,
          agentName: 'A',
          listings: [
            { listingId: 'l1', label: 'One' },
            { listingId: 'l2', label: 'Two' },
          ],
        },
      ]),
    });
    const res = await runOwnerReportSweep(d);
    expect(d.generateCommentary).toHaveBeenCalledTimes(1);
    expect(res.listings).toBe(2);
    expect(res.sent).toBe(1);
  });

  it('sends nothing when the agent has no opted-in listing with activity', async () => {
    const d = deps({
      loadStats: vi.fn(async () => ({ ...STATS, views: 0, enquiries: 0, viewingsBooked: 0 })),
    });
    expect(await runOwnerReportSweep(d)).toEqual({ sent: 0, listings: 0, costUsd: 0 });
  });
});

describe('formatOwnerReportEmail escaping', () => {
  it('escapes listing, agent and model text in the HTML body', () => {
    const mail = formatOwnerReportEmail({
      locale: 'en',
      agentName: "R&D <b>Ana</b> $& $'",
      reports: [
        {
          stats: { ...STATS, listingLabel: '<img src=x>' },
          commentary: '<script>alert(1)</script>',
        },
      ],
    });
    expect(mail.bodyHtml).not.toMatch(/<(?:img|script|b>Ana)/i);
    expect(mail.bodyHtml).toContain("R&amp;D &lt;b&gt;Ana&lt;/b&gt; $&amp; $'");
  });
});
