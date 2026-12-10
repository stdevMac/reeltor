import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('inbox and lead message timezone wiring', () => {
  it('passes the loaded agent timezone into inbox MessageRow', () => {
    const page = readFileSync(
      resolve(__dirname, '../src/app/[locale]/app/inbox/[id]/page.tsx'),
      'utf8',
    );
    expect(page).toContain('timeZone={agentTz}');
    expect(page).toContain('formatLocalClock');
  });

  it('loads agent_profile.timezone for lead preview and timeline', () => {
    const page = readFileSync(
      resolve(__dirname, '../src/app/[locale]/app/leads/[id]/page.tsx'),
      'utf8',
    );
    expect(page).toContain('agentProfile.timezone');
    expect(page).toContain('timeZone={timeZone}');
  });
});
