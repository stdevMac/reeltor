import { describe, expect, it } from 'vitest';

import { withSystemChromiumExecutable } from '../src/chromium-launch';

describe('withSystemChromiumExecutable', () => {
  const original = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;

  it('leaves launch options unchanged when no system executable is configured', () => {
    delete process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH;
    const options = { headless: true as const, args: ['--no-sandbox'] };
    expect(withSystemChromiumExecutable(options)).toBe(options);
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = original;
  });

  it('adds the configured chromium executable path', () => {
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = '/usr/bin/chromium-browser';
    expect(withSystemChromiumExecutable({ headless: true })).toEqual({
      headless: true,
      executablePath: '/usr/bin/chromium-browser',
    });
    process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = original;
  });
});
