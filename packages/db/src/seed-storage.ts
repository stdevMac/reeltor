import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, relative, resolve, sep } from 'node:path';

export type SeedStorageMode = 'local' | 'remote';

export interface SeedStorageEnvironment {
  REELTOR_SEED_REMOTE_R2?: string;
  R2_ACCOUNT_ID?: string;
  R2_ACCESS_KEY_ID?: string;
  R2_SECRET_ACCESS_KEY?: string;
}

export interface SeedR2Credentials {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
}

function trimmedCredential(value: string | undefined): string | null {
  const trimmed = value?.trim();
  return trimmed ? trimmed : null;
}

export function seedR2Credentials(env: SeedStorageEnvironment): SeedR2Credentials | null {
  const accountId = trimmedCredential(env.R2_ACCOUNT_ID);
  const accessKeyId = trimmedCredential(env.R2_ACCESS_KEY_ID);
  const secretAccessKey = trimmedCredential(env.R2_SECRET_ACCESS_KEY);
  return accountId && accessKeyId && secretAccessKey
    ? { accountId, accessKeyId, secretAccessKey }
    : null;
}

/**
 * Remote seed writes are deliberately opt-in: credentials may be present for
 * normal app operation while a developer only intends to populate local demo
 * assets.
 */
export function chooseSeedStorage(env: SeedStorageEnvironment): SeedStorageMode {
  return env.REELTOR_SEED_REMOTE_R2 === '1' && seedR2Credentials(env) ? 'remote' : 'local';
}

export function resolveSeedPath(root: string, candidate: string, kind: 'source' | 'destination'): string {
  const hasParentSegment = candidate.split(/[\\/]+/).includes('..');
  const hasWindowsAbsolutePrefix = /^[A-Za-z]:[\\/]|^\\\\/.test(candidate);
  if (!candidate || isAbsolute(candidate) || hasWindowsAbsolutePrefix || hasParentSegment) {
    throw new Error(`Invalid seed ${kind} path: must remain strictly under its configured root`);
  }

  const absoluteRoot = resolve(root);
  const resolved = resolve(absoluteRoot, candidate);
  const relativePath = relative(absoluteRoot, resolved);
  if (
    !relativePath ||
    relativePath === '..' ||
    relativePath.startsWith(`..${sep}`) ||
    isAbsolute(relativePath)
  ) {
    throw new Error(`Invalid seed ${kind} path: must remain strictly under its configured root`);
  }
  return resolved;
}

export async function writeSeedAsset({
  mode,
  localRoot,
  key,
  body,
  remoteWrite,
}: {
  mode: SeedStorageMode;
  localRoot: string;
  key: string;
  body: Buffer;
  remoteWrite: () => Promise<void>;
}): Promise<void> {
  const destination = resolveSeedPath(localRoot, key, 'destination');
  if (mode === 'remote') {
    await remoteWrite();
    return;
  }

  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, body);
}
