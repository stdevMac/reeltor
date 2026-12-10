import { defineConfig } from 'drizzle-kit';
import { loadSaasEnv } from './src/saas-env';

loadSaasEnv();

const url =
  process.env.DATABASE_URL ??
  'postgres://reeltor:reeltor@localhost:5432/reeltor';

export default defineConfig({
  schema: './src/schema.ts',
  out: './migrations',
  dialect: 'postgresql',
  dbCredentials: { url },
});
