import { describe, expect, it, vi } from 'vitest';
import { buildOpsAlertEmail, opsAlert, opsAlertDedupeKey } from './ops-alert.js';

function fakeRedis(seen = new Set<string>()) {
  return {
    set: vi.fn(async (key: string, _v: string, _ex: string, _ttl: number, nx: string) => {
      if (nx === 'NX' && seen.has(key)) return null;
      seen.add(key);
      return 'OK';
    }),
  };
}

describe('opsAlertDedupeKey', () => {
  it('collapses the same rule + subject inside one window', () => {
    const a = opsAlertDedupeKey('worker_heartbeat_stale', 'worker');
    const b = opsAlertDedupeKey('worker_heartbeat_stale', 'worker');
    expect(a).toBe(b);
    expect(a).toMatch(/^reeltor:ops-alert:worker_heartbeat_stale:worker$/);
  });
});

describe('buildOpsAlertEmail', () => {
  it('renders subject, plain detail and no em dashes', () => {
    const mail = buildOpsAlertEmail({
      rule: 'backup_stale',
      severity: 'critical',
      subject: 'postgres',
      detail: 'newest verified backup is 51h old (threshold 30h)',
      releaseSha: 'abc1234',
    });
    expect(mail.subject).toBe('[Realtor CRITICAL] backup_stale: postgres');
    expect(mail.text).toContain('newest verified backup is 51h old');
    expect(mail.text).toContain('abc1234');
    expect(mail.text).not.toMatch(/[\u2013\u2014]/);
  });
});

describe('opsAlert', () => {
  it('sends once per dedupe window and reports skipped on the repeat', async () => {
    const redis = fakeRedis();
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 200 }));
    const args = {
      rule: 'queue_wedged' as const,
      severity: 'critical' as const,
      subject: 'process-video',
      detail: 'oldest waiter 45m, no activity',
    };
    const first = await opsAlert(args, { redis, fetchImpl, recipients: ['ops@x.test'], apiKey: 're_x' });
    const second = await opsAlert(args, { redis, fetchImpl, recipients: ['ops@x.test'], apiKey: 're_x' });
    expect(first).toEqual({ sent: true });
    expect(second).toEqual({ sent: false, reason: 'deduped' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('never throws when there are no recipients', async () => {
    const res = await opsAlert(
      { rule: 'backup_stale', severity: 'warning', subject: 'postgres', detail: 'x' },
      { redis: fakeRedis(), fetchImpl: vi.fn(), recipients: [], apiKey: 're_x' },
    );
    expect(res).toEqual({ sent: false, reason: 'no_recipients' });
  });
});
