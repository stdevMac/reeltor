import { describe, expect, it } from 'vitest';
import { summarizePlatformHealth } from '@/lib/platform-health';

const NOW = Date.parse('2026-07-24T12:00:00.000Z');

describe('summarizePlatformHealth', () => {
  it('is OK when every signal is fresh', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: { at: new Date(NOW - 3_600_000).toISOString(), offsite: true },
      queues: { 'process-video': { oldestWaitingAgeMs: 1000, lastActivityAt: new Date(NOW).toISOString() } },
      release: 'abc1234',
    });
    expect(s.overall).toBe('ok');
    expect(s.rows.every((r) => r.state === 'ok')).toBe(true);
  });

  it('degrades on a stale worker heartbeat', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 600_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: { at: new Date(NOW - 3_600_000).toISOString(), offsite: true },
      queues: {},
      release: 'abc1234',
    });
    expect(s.overall).toBe('down');
    expect(s.rows.find((r) => r.key === 'worker')?.state).toBe('down');
  });

  it('does not report the messaging runner as down when no channel is configured', () => {
    const input = {
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: null,
      backup: { at: new Date(NOW - 3_600_000).toISOString(), offsite: true },
      queues: {},
      release: 'abc1234',
    };
    expect(summarizePlatformHealth({ ...input, messagingEnabled: false }).overall).toBe('ok');
    expect(summarizePlatformHealth({ ...input, messagingEnabled: true }).overall).toBe('down');
  });

  it('warns when the newest backup is local-only', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: { at: new Date(NOW - 3_600_000).toISOString(), offsite: false },
      queues: {},
      release: 'abc1234',
    });
    expect(s.rows.find((r) => r.key === 'backup')?.state).toBe('warn');
    expect(s.overall).toBe('warn');
  });

  it('warns when the newest backup explicitly omitted the Redis archive', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: { at: new Date(NOW - 3_600_000).toISOString(), offsite: true, redisIncluded: false },
      queues: {},
      release: 'abc1234',
    });
    const backupRow = s.rows.find((r) => r.key === 'backup');
    expect(backupRow?.state).toBe('warn');
    expect(backupRow?.backupRedisIncluded).toBe(false);
    expect(s.overall).toBe('warn');
  });

  it('stays ok when redisIncluded is true', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: { at: new Date(NOW - 3_600_000).toISOString(), offsite: true, redisIncluded: true },
      queues: {},
      release: 'abc1234',
    });
    const backupRow = s.rows.find((r) => r.key === 'backup');
    expect(backupRow?.state).toBe('ok');
    expect(backupRow?.backupRedisIncluded).toBe(true);
  });

  it('stays ok when redisIncluded is absent (old-format heartbeat), not a silent warn', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: { at: new Date(NOW - 3_600_000).toISOString(), offsite: true },
      queues: {},
      release: 'abc1234',
    });
    const backupRow = s.rows.find((r) => r.key === 'backup');
    expect(backupRow?.state).toBe('ok');
    expect(backupRow?.backupRedisIncluded).toBe(null);
  });

  // Production steady state: the backups service mounts no redis_data, so
  // backup.sh reports redis_included=false with redis_status="absent" on EVERY
  // cycle. That is a by-design no-op, not a degraded backup — grading it would
  // pin this row amber forever.
  it('stays ok when the Redis dir was never mounted (redis_status "absent")', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: {
        at: new Date(NOW - 3_600_000).toISOString(),
        offsite: true,
        redisIncluded: false,
        redisStatus: 'absent',
      },
      queues: {},
      release: 'abc1234',
    });
    const backupRow = s.rows.find((r) => r.key === 'backup');
    expect(backupRow?.state).toBe('ok');
    expect(backupRow?.backupRedisIncluded).toBe(null);
    expect(s.overall).toBe('ok');
  });

  it('still warns when Redis data IS mounted but the archive failed', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: {
        at: new Date(NOW - 3_600_000).toISOString(),
        offsite: true,
        redisIncluded: false,
        redisStatus: 'archive-failed',
      },
      queues: {},
      release: 'abc1234',
    });
    const backupRow = s.rows.find((r) => r.key === 'backup');
    expect(backupRow?.state).toBe('warn');
    expect(backupRow?.backupRedisIncluded).toBe(false);
  });

  it('does not degrade a default install that has no release label', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backup: { at: new Date(NOW - 3_600_000).toISOString(), offsite: true },
      queues: {},
      release: null,
    });
    expect(s.rows.find((r) => r.key === 'release')).toMatchObject({
      state: 'ok',
      detail: 'not reported',
    });
    expect(s.overall).toBe('ok');
  });

  it('does not call an old one-off backup an outage when no daily backup runs', () => {
    const s = summarizePlatformHealth({
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      backupScheduled: false,
      backup: { at: new Date(NOW - 720 * 3_600_000).toISOString(), offsite: true },
      queues: {},
      release: '1.4.0',
    });
    expect(s.rows.find((r) => r.key === 'backup')).toMatchObject({
      state: 'warn',
      detail: expect.stringContaining('no daily backup'),
    });
  });

  it('warns when no backup was ever reported and goes down when it is stale', () => {
    const input = {
      now: NOW,
      workerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      waRunnerHeartbeatAt: new Date(NOW - 10_000).toISOString(),
      queues: {},
      release: '1.4.0',
    };
    expect(summarizePlatformHealth({ ...input, backup: null }).overall).toBe('warn');
    expect(
      summarizePlatformHealth({
        ...input,
        backup: { at: new Date(NOW - 31 * 3_600_000).toISOString(), offsite: true },
      }).overall,
    ).toBe('down');
  });
});
