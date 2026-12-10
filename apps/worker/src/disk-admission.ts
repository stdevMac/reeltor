/**
 * Fail-closed disk admission for video (and other scratch-heavy) jobs.
 *
 * Before starting work that can write multi-GB intermediates under /tmp,
 * reject when free space on the admission path is below DISK_MIN_FREE_BYTES.
 * Callers should requeue/delay rather than mark the job permanently failed.
 */
import { statfs } from 'node:fs/promises';

export class DiskAdmissionError extends Error {
  readonly code = 'DISK_ADMISSION' as const;
  readonly retryable = true;
  readonly freeBytes: number;
  readonly minFreeBytes: number;
  readonly path: string;

  constructor(opts: {
    path: string;
    freeBytes: number;
    minFreeBytes: number;
    message?: string;
  }) {
    super(
      opts.message ??
        `Insufficient free disk on ${opts.path}: free=${opts.freeBytes} min=${opts.minFreeBytes}`,
    );
    this.name = 'DiskAdmissionError';
    this.freeBytes = opts.freeBytes;
    this.minFreeBytes = opts.minFreeBytes;
    this.path = opts.path;
  }
}

export type DiskStats = {
  bavail: number;
  bsize: number;
};

export type DiskAdmissionDeps = {
  /** Override for tests. */
  statfs?: (path: string) => Promise<DiskStats>;
  path?: string;
  minFreeBytes?: number;
};

const DEFAULT_MIN_FREE_BYTES = 512 * 1024 * 1024; // 512 MiB

export function resolveMinFreeBytes(
  envValue: string | undefined = process.env.DISK_MIN_FREE_BYTES,
): number {
  if (envValue == null || envValue.trim() === '') return DEFAULT_MIN_FREE_BYTES;
  const n = Number(envValue);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`DISK_MIN_FREE_BYTES must be a non-negative number (got ${envValue})`);
  }
  return Math.floor(n);
}

export function resolveAdmissionPath(
  envValue: string | undefined = process.env.DISK_ADMISSION_PATH,
): string {
  const p = (envValue ?? '/tmp').trim();
  return p || '/tmp';
}

export async function assertDiskAdmission(
  deps: DiskAdmissionDeps = {},
): Promise<{ freeBytes: number; minFreeBytes: number; path: string }> {
  const path = deps.path ?? resolveAdmissionPath();
  const minFreeBytes = deps.minFreeBytes ?? resolveMinFreeBytes();
  const stat =
    deps.statfs ??
    (async (p: string) => {
      const s = await statfs(p);
      return { bavail: Number(s.bavail), bsize: Number(s.bsize) };
    });

  let freeBytes: number;
  try {
    const s = await stat(path);
    freeBytes = s.bavail * s.bsize;
  } catch (err) {
    // Fail closed: cannot measure free space → refuse to start the job.
    throw new DiskAdmissionError({
      path,
      freeBytes: -1,
      minFreeBytes,
      message: `Disk admission failed to stat ${path}: ${
        err instanceof Error ? err.message : String(err)
      }`,
    });
  }

  if (freeBytes < minFreeBytes) {
    throw new DiskAdmissionError({ path, freeBytes, minFreeBytes });
  }

  return { freeBytes, minFreeBytes, path };
}
