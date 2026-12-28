import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const route = readFileSync(resolve(__dirname, 'route.ts'), 'utf8');

function historySelect(): string {
  const match = route.match(
    /async function loadHistory[\s\S]*?\.select\(\{([\s\S]*?)\}\)\s*\n\s*\.from\(messages\)/,
  );
  expect(match, 'missing loadHistory column select').not.toBeNull();
  return match![1];
}

describe('listing-chat loadHistory column select', () => {
  it('never loads waMessageId, media, aiMeta, or senderJid', () => {
    const columns = historySelect();
    expect(columns).not.toContain('waMessageId');
    expect(columns).not.toContain('media');
    expect(columns).not.toContain('aiMeta');
    expect(columns).not.toContain('senderJid');
    expect(route).not.toMatch(/\.select\(\)\s*\n\s*\.from\(messages\)/);
  });

  it('still selects who spoke and bodyText', () => {
    const columns = historySelect();
    expect(columns).toContain('messageSpeakerSql()');
    expect(columns).toContain('messages.bodyText');
  });
});
