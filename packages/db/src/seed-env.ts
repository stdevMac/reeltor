// Side-effect import: loads saas/.env before seed.ts imports ./client.
export { loadSaasEnv, saasRootFromModuleUrl } from './saas-env';
import { loadSaasEnv } from './saas-env';

export const SAAS_ROOT_PATH = loadSaasEnv();
