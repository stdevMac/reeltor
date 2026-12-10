import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('video detail timezone wiring', () => {
  it('loads agent_profile.timezone and passes it to VideoResult', () => {
    const page = readFileSync(
      resolve(__dirname, '../src/app/[locale]/app/videos/[id]/page.tsx'),
      'utf8',
    );
    expect(page).toContain('agentProfile.timezone');
    expect(page).toContain('timeZone={timeZone}');
  });
});
