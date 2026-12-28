import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendEmail } = vi.hoisted(() => ({ sendEmail: vi.fn() }));
// No importOriginal: a renamed or moved export must break this suite.
vi.mock('@reeltor/storage-notify/email', () => ({ sendEmail }));

import { sendWorkerEmail } from '../src/email-sender.js';
import { opsAlert } from '../src/ops-alert.js';
import { evaluateOpsRules, type OpsSnapshot } from '../src/ops-alert-rules.js';

const alert = {
  rule: 'queue_wedged',
  severity: 'critical',
  subject: 'media',
  detail: 'stuck',
} as const;

beforeEach(() => sendEmail.mockReset());

describe('sendWorkerEmail through the shared transport', () => {
  it('reports a skipped send and never overrides the configured sender', async () => {
    sendEmail.mockResolvedValue({ sent: false, skipped: 'no_client' });
    await expect(
      sendWorkerEmail({ to: 'a@example.com', subject: 's', html: 'h' }),
    ).resolves.toEqual({ sent: false, detail: 'no_client' });
    expect(sendEmail.mock.calls[0]![0]).not.toHaveProperty('from');
    expect(sendEmail.mock.calls[0]![1].timeoutMs).toBeGreaterThan(0);
  });
});

describe('opsAlert', () => {
  function redis() {
    const keys = new Set<string>();
    return {
      set: async (key: string) => {
        if (keys.has(key)) return null;
        keys.add(key);
        return 'OK';
      },
      del: async (key: string) => keys.delete(key),
    };
  }

  it('uses the configured transport without a Resend key', async () => {
    sendEmail.mockResolvedValue({ sent: true });
    await expect(
      opsAlert(alert, { redis: redis(), recipients: ['ops@example.com'] }),
    ).resolves.toEqual({ sent: true });
  });

  it('does not mute the rule for hours when the send fails', async () => {
    const deps = { redis: redis(), recipients: ['ops@example.com'] };
    sendEmail.mockRejectedValueOnce(new Error('smtp down'));
    await expect(opsAlert(alert, deps)).resolves.toEqual({
      sent: false,
      reason: 'send_failed',
    });
    sendEmail.mockResolvedValueOnce({ sent: true });
    await expect(opsAlert(alert, deps)).resolves.toEqual({ sent: true });
    await expect(opsAlert(alert, deps)).resolves.toEqual({
      sent: false,
      reason: 'deduped',
    });
  });
});

describe('evaluateOpsRules on a default self-hosted stack', () => {
  const now = Date.parse('2026-07-01T12:00:00Z');
  const snapshot: OpsSnapshot = {
    now,
    workerHeartbeat: { at: new Date(now).toISOString(), queues: {} },
    waRunnerHeartbeatAt: new Date(now).toISOString(),
    backupHeartbeat: null,
    videosLast24h: { total: 0, failed: 0 },
    importsLast24h: [],
    whatsappSessions: [{ userId: 'u1', connected: true, lastInboundAt: null }],
  };

  it('stays quiet with no backup job and a freshly paired number', () => {
    expect(evaluateOpsRules(snapshot)).toEqual([]);
  });

  it('still alerts when a reporting backup goes stale', () => {
    const rules = evaluateOpsRules({
      ...snapshot,
      backupHeartbeat: {
        at: new Date(now - 72 * 3_600_000).toISOString(),
        offsite: true,
      },
    }).map((r) => r.rule);
    expect(rules).toEqual(['backup_stale']);
  });
});
