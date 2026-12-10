import type { LaunchOptions } from 'playwright';

export function withSystemChromiumExecutable(options: LaunchOptions): LaunchOptions {
  const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH?.trim();
  if (!executablePath) return options;
  return { ...options, executablePath };
}
