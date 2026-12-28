import { randomUUID } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { agentProfile, db, users } from '@reeltor/db';
import { resolvePrimaryAgentUserId } from './primary-agent';
import { telegramBotOf } from './public-page-loaders';

vi.mock('./primary-agent', () => ({ resolvePrimaryAgentUserId: vi.fn() }));

afterEach(() => vi.unstubAllEnvs());

it('shows the bot only on the pages of the agent who gets its messages', async () => {
  vi.stubEnv('TELEGRAM_BOT_USERNAME', 'CasaBot');
  const [one, two] = await db
    .insert(users)
    .values([{ email: `${randomUUID()}@test.local` }, { email: `${randomUUID()}@test.local` }])
    .returning();
  const slugs = [`a-${randomUUID()}`, `b-${randomUUID()}`];
  await db.insert(agentProfile).values([
    { userId: one!.id, slug: slugs[0]!, displayName: 'A' },
    { userId: two!.id, slug: slugs[1]!, displayName: 'B' },
  ]);
  vi.mocked(resolvePrimaryAgentUserId).mockResolvedValue(two!.id);
  expect(await telegramBotOf(slugs[0]!)).toBeNull();
  expect(await telegramBotOf(slugs[1]!)).toBe('CasaBot');
  expect(await telegramBotOf(null)).toBeNull();
});
