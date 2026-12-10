import { describe, expect, it, vi } from 'vitest';

vi.mock('@/lib/admin', () => ({ adminGuard: vi.fn() }));

import {
  assertSafeIntegrationUrl,
  IntegrationSsrfError,
  isBlockedIpAddress,
} from './route';

describe('integration test SSRF protection', () => {
  it('blocks cloud metadata & link-local IPs', () => {
    expect(isBlockedIpAddress('169.254.169.254')).toBe(true);
    expect(isBlockedIpAddress('169.254.0.1')).toBe(true);
    expect(isBlockedIpAddress('0.0.0.0')).toBe(true);
    expect(isBlockedIpAddress('fe80::1')).toBe(true);
    expect(isBlockedIpAddress('fd00:ec2::254')).toBe(true);
    expect(isBlockedIpAddress('::ffff:169.254.169.254')).toBe(true);
  });

  it('allows operator-configured private container & loopback IPs', () => {
    expect(isBlockedIpAddress('10.0.0.5')).toBe(false);
    expect(isBlockedIpAddress('172.18.0.4')).toBe(false);
    expect(isBlockedIpAddress('192.168.1.50')).toBe(false);
    expect(isBlockedIpAddress('127.0.0.1')).toBe(false);
  });

  it('rejects metadata URLs and non-http schemes', async () => {
    await expect(
      assertSafeIntegrationUrl('http://169.254.169.254/latest/meta-data/'),
    ).rejects.toThrow(IntegrationSsrfError);
    await expect(
      assertSafeIntegrationUrl('http://metadata.google.internal/computeMetadata/v1/'),
    ).rejects.toThrow(IntegrationSsrfError);
    await expect(
      assertSafeIntegrationUrl('file:///etc/passwd'),
    ).rejects.toThrow(IntegrationSsrfError);
    await expect(
      assertSafeIntegrationUrl('http://[fd00:ec2::254]/latest/meta-data/'),
    ).rejects.toThrow(IntegrationSsrfError);
  });

  it('accepts valid operator-configured private IP service URLs', async () => {
    const ollama = await assertSafeIntegrationUrl('http://172.18.0.5:11434/v1');
    expect(ollama.hostname).toBe('172.18.0.5');
    const minio = await assertSafeIntegrationUrl('http://127.0.0.1:9000');
    expect(minio.port).toBe('9000');
  });
});
