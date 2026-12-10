import postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import * as schema from './schema';

declare global {
  var __reeltorDb__: ReturnType<typeof drizzle> | undefined;
  var __reeltorPgClient__: ReturnType<typeof postgres> | undefined;
}

function makeDb() {
  const url =
    process.env.DATABASE_URL ||
    (process.env.NEXT_PHASE === 'phase-production-build'
      ? 'postgresql://build-placeholder@localhost:5432/reeltor'
      : undefined);
  if (!url) throw new Error('DATABASE_URL is not set');
  const client = postgres(url, { max: 10 });
  globalThis.__reeltorPgClient__ = client;
  return drizzle(client, { schema });
}

export const db: ReturnType<typeof drizzle> =
  globalThis.__reeltorDb__ ?? (globalThis.__reeltorDb__ = makeDb());

export { schema };
