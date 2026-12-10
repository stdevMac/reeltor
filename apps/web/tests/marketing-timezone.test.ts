import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('marketing studio timezone wiring', () => {
  it('loads agent_profile.timezone and passes it to PostReady', () => {
    const page = readFileSync(
      resolve(__dirname, '../src/app/[locale]/app/marketing/page.tsx'),
      'utf8',
    );
    expect(page).toContain('agentProfile.timezone');
    expect(page).toContain('timeZone={timeZone}');
  });
});
