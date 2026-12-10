type ViewingCompositeTestEnvironment = {
  WORKER_TEST_DATABASE_URL?: string;
};

const FENCE_ERROR =
  'dedicated viewing composite test database must be an explicit local non-shared *_test database';

/**
 * This suite clears job_outbox before exercising the real publisher. Unlike
 * other worker integration tests, it must never fall back to shared
 * `reeltor_test`; callers must provision and name a disposable database.
 */
export function resolveViewingCompositeTestDatabaseUrl(
  env: ViewingCompositeTestEnvironment = process.env,
): string {
  const candidate = env.WORKER_TEST_DATABASE_URL;
  if (!candidate) throw new Error(FENCE_ERROR);

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(FENCE_ERROR);
  }
  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error(FENCE_ERROR);
  }
  if (!['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    throw new Error(FENCE_ERROR);
  }

  let databaseName: string;
  try {
    databaseName = decodeURIComponent(parsed.pathname.slice(1));
  } catch {
    throw new Error(FENCE_ERROR);
  }
  if (
    !databaseName.endsWith('_test') ||
    databaseName === 'reeltor_test' ||
    databaseName.includes('/')
  ) {
    throw new Error(FENCE_ERROR);
  }
  return candidate;
}
