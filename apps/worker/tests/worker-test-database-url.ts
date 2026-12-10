const DEFAULT_WORKER_TEST_DATABASE_URL =
  'postgres://reeltor:reeltor@localhost:5433/reeltor_test';

type WorkerTestEnvironment = {
  WORKER_TEST_DATABASE_URL?: string;
  DATABASE_URL?: string;
};

export function resolveWorkerTestDatabaseUrl(
  env: WorkerTestEnvironment = process.env,
): string {
  const candidate =
    env.WORKER_TEST_DATABASE_URL ?? DEFAULT_WORKER_TEST_DATABASE_URL;

  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error('worker test database URL is malformed');
  }

  if (parsed.protocol !== 'postgres:' && parsed.protocol !== 'postgresql:') {
    throw new Error('worker test database URL must use PostgreSQL');
  }

  let databaseName: string;
  try {
    databaseName = decodeURIComponent(parsed.pathname.slice(1));
  } catch {
    throw new Error('worker test database name is malformed');
  }
  if (!databaseName || databaseName.includes('/') || !/(^|_)test($|_)/i.test(databaseName)) {
    throw new Error(
      `worker test database name must contain a distinct test segment: ${databaseName || '(empty)'}`,
    );
  }

  return candidate;
}
