import { describe, it, expect } from 'vitest';
import {
  assertDiskAdmission,
  DiskAdmissionError,
  resolveMinFreeBytes,
  resolveAdmissionPath,
} from '../src/disk-admission.js';

describe('resolveMinFreeBytes', () => {
  it('defaults to 512 MiB', () => {
    expect(resolveMinFreeBytes(undefined)).toBe(512 * 1024 * 1024);
    expect(resolveMinFreeBytes('')).toBe(512 * 1024 * 1024);
  });

  it('parses positive env values', () => {
    expect(resolveMinFreeBytes('1024')).toBe(1024);
  });

  it('rejects invalid env values', () => {
    expect(() => resolveMinFreeBytes('nope')).toThrow(/non-negative number/);
    expect(() => resolveMinFreeBytes('-1')).toThrow(/non-negative number/);
  });
});

describe('resolveAdmissionPath', () => {
  it('defaults to /tmp', () => {
    expect(resolveAdmissionPath(undefined)).toBe('/tmp');
    expect(resolveAdmissionPath('  ')).toBe('/tmp');
  });

  it('honors override', () => {
    expect(resolveAdmissionPath('/var/lib/reeltor')).toBe('/var/lib/reeltor');
  });
});

describe('assertDiskAdmission', () => {
  it('passes when free space is above threshold', async () => {
    const result = await assertDiskAdmission({
      path: '/tmp',
      minFreeBytes: 1000,
      statfs: async () => ({ bavail: 10, bsize: 1000 }),
    });
    expect(result.freeBytes).toBe(10_000);
  });

  it('throws retryable DiskAdmissionError when free space is low', async () => {
    await expect(
      assertDiskAdmission({
        path: '/tmp',
        minFreeBytes: 50_000,
        statfs: async () => ({ bavail: 10, bsize: 1000 }),
      }),
    ).rejects.toMatchObject({
      name: 'DiskAdmissionError',
      code: 'DISK_ADMISSION',
      retryable: true,
      freeBytes: 10_000,
      minFreeBytes: 50_000,
    });
  });

  it('fails closed when statfs throws', async () => {
    await expect(
      assertDiskAdmission({
        path: '/missing',
        minFreeBytes: 1,
        statfs: async () => {
          throw new Error('ENOENT');
        },
      }),
    ).rejects.toBeInstanceOf(DiskAdmissionError);
  });
});
