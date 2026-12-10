import { describe, expect, it } from 'vitest';
import { deriveBackupRedisState, evaluateBackupRedisAlert } from './ops-alert-sweep.js';

/**
 * Pure-mock: exercises only deriveBackupRedisState / evaluateBackupRedisAlert,
 * which are plain string/object functions. collectOpsSnapshot itself talks to
 * Postgres and Redis and is deliberately not exercised here.
 */
describe('deriveBackupRedisState', () => {
  it('reads an explicit redis_included: false (round-3 heartbeat, archive failed)', () => {
    const raw =
      '{"at":"2026-07-31T03:00:00Z","name":"20260731T030000Z","offsite":true,"redis_included":false,"redis_status":"archive-failed"}';
    expect(deriveBackupRedisState(raw)).toEqual({ included: false, status: 'archive-failed' });
  });

  it('reads an explicit redis_included: true (round-3 heartbeat, archive succeeded)', () => {
    const raw =
      '{"at":"2026-07-31T03:00:00Z","name":"20260731T030000Z","offsite":true,"redis_included":true,"redis_status":"included"}';
    expect(deriveBackupRedisState(raw)).toEqual({ included: true, status: 'included' });
  });

  it('treats an old-format heartbeat missing the field as absent, not false', () => {
    const raw = '{"at":"2026-07-31T03:00:00Z","name":"20260731T030000Z","offsite":true}';
    expect(deriveBackupRedisState(raw)).toEqual({ included: null, status: null });
  });

  it('treats no heartbeat at all as absent', () => {
    expect(deriveBackupRedisState(null)).toEqual({ included: null, status: null });
  });

  it('treats unparseable JSON as absent', () => {
    expect(deriveBackupRedisState('not json')).toEqual({ included: null, status: null });
  });
});

describe('evaluateBackupRedisAlert', () => {
  it('warns on an explicit false', () => {
    const alert = evaluateBackupRedisAlert({ included: false, status: 'archive-failed' });
    expect(alert).not.toBeNull();
    expect(alert?.severity).toBe('warning');
    expect(alert?.subject).toBe('redis');
    expect(alert?.detail).toContain('archive-failed');
  });

  it('stays silent on an absent field (old-format heartbeat)', () => {
    expect(evaluateBackupRedisAlert({ included: null, status: null })).toBeNull();
  });

  it('stays silent on an explicit true', () => {
    expect(evaluateBackupRedisAlert({ included: true, status: 'included' })).toBeNull();
  });

  it('stays silent on a raced-but-published GNU tar archive', () => {
    expect(evaluateBackupRedisAlert({ included: true, status: 'included-raced' })).toBeNull();
  });

  // The production steady state: docker-compose.prod.yml mounts no redis_data
  // into the backups service, so EVERY cycle reports included=false /
  // status="absent". Alerting on it would warn ~4x/day forever about a healthy
  // backup and bury the Postgres critical.
  it('stays silent when the Redis dir is simply not mounted (status "absent")', () => {
    expect(evaluateBackupRedisAlert({ included: false, status: 'absent' })).toBeNull();
  });

  it('still warns when Redis data IS mounted but tar is missing', () => {
    const alert = evaluateBackupRedisAlert({ included: false, status: 'tar-missing' });
    expect(alert).not.toBeNull();
    expect(alert?.severity).toBe('warning');
  });

  it('never escalates to critical, so it cannot page at the same severity as a missing backup', () => {
    const alert = evaluateBackupRedisAlert({ included: false, status: null });
    expect(alert?.severity).not.toBe('critical');
  });
});
