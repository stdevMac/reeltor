import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { config as dotenvConfig } from 'dotenv';

type DotenvConfig = typeof dotenvConfig;

interface LoadSaasEnvOptions {
  moduleUrl?: string;
  dotenvConfig?: DotenvConfig;
}

export function saasRootFromModuleUrl(moduleUrl = import.meta.url): string {
  return resolve(dirname(fileURLToPath(moduleUrl)), '..', '..', '..');
}

export function loadSaasEnv({
  moduleUrl = import.meta.url,
  dotenvConfig: loadDotenv = dotenvConfig,
}: LoadSaasEnvOptions = {}): string {
  const saasRoot = saasRootFromModuleUrl(moduleUrl);

  loadDotenv({
    path: resolve(saasRoot, '.env'),
    override: false,
  });

  return saasRoot;
}
