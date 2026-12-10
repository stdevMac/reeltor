import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// Structural guard, not a DB test: the inbox list query must never be emitted
// without a LIMIT. The real fix (keyset pagination) is owned by the inbox plan;
// this backstop caps the blast radius of an unbounded scan on a live box.
const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(resolve(HERE, '../src/lib/threads.ts'), 'utf8');

describe('inbox thread list is bounded', () => {
  it('exports a hard ceiling', async () => {
    const mod = await import('@/lib/threads');
    expect(mod.THREAD_LIST_HARD_LIMIT).toBeGreaterThan(0);
    expect(mod.THREAD_LIST_HARD_LIMIT).toBeLessThanOrEqual(500);
  });

  it('applies .limit() to the conversation list select', () => {
    const marker = '.orderBy(desc(conversations.lastMessageAt), desc(conversations.id))';
    const at = SRC.indexOf(marker);
    expect(at, 'listConversationsPageForAgent orderBy marker missing').toBeGreaterThanOrEqual(0);
    const listQuery = SRC.slice(Math.max(0, at - 900), at + 200);
    expect(listQuery).toContain('.limit(');
  });
});
