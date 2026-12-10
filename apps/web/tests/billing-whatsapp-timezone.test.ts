import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

describe('WhatsApp timezone wiring', () => {
  it('formats last-connected time with agent_profile.timezone', () => {
    const page = readFileSync(
      resolve(__dirname, '../src/app/[locale]/app/whatsapp/page.tsx'),
      'utf8',
    );
    expect(page).toContain('formatLocalClock');
    expect(page).toContain(
      'formatDate(session.lastConnectedAt, locale, profile?.timezone)',
    );
  });
});
