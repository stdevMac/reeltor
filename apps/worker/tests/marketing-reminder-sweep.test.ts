import { describe, expect, it } from 'vitest';
import {
  runMarketingReminderSweep,
  type MarketingReminderSweepDeps,
} from '../src/marketing-reminder-sweep.js';

describe('runMarketingReminderSweep', () => {
  it('sends claimed due reminders', async () => {
    const sent: string[] = [];
    const deps: MarketingReminderSweepDeps = {
      now: () => new Date('2026-07-01T12:00:00Z'),
      appUrl: 'https://example.com',
      claimDuePosts: async () => [
        {
          id: 'p1',
          userId: 'u1',
          userEmail: 'a@test.local',
          userLocale: 'en',
          caption: 'Hello',
          template: 'just_listed',
          scheduledAt: new Date('2026-07-01T11:30:00Z'),
          reminderClaimToken: 'claim-a',
        },
      ],
      markReminderSent: async () => undefined,
      releaseReminderClaim: async () => undefined,
      sendReminder: async (args) => {
        sent.push(args.postId);
        expect(args.marketingHref).toBe(
          'https://example.com/en/app/marketing?post=p1',
        );
        return { sent: true };
      },
    };

    const count = await runMarketingReminderSweep(deps);

    expect(count).toBe(1);
    expect(sent).toEqual(['p1']);
  });

  it('treats claimed rows as idempotent even when email is unconfigured', async () => {
    const deps: MarketingReminderSweepDeps = {
      now: () => new Date('2026-07-01T12:00:00Z'),
      appUrl: 'https://example.com',
      claimDuePosts: async () => [
        {
          id: 'p1',
          userId: 'u1',
          userEmail: 'a@test.local',
          userLocale: 'en',
          caption: null,
          template: 'brand_card',
          scheduledAt: new Date('2026-07-01T11:30:00Z'),
          reminderClaimToken: 'claim-a',
        },
      ],
      markReminderSent: async () => undefined,
      releaseReminderClaim: async () => undefined,
      sendReminder: async () => ({ sent: false, skipped: 'no_client' }),
    };

    const count = await runMarketingReminderSweep(deps);

    expect(count).toBe(1);
  });

  it('releases a claimed reminder and rethrows when email delivery fails', async () => {
    const released: string[] = [];
    const deps: MarketingReminderSweepDeps = {
      now: () => new Date('2026-07-01T12:00:00Z'),
      appUrl: 'https://example.com',
      claimDuePosts: async () => [
        {
          id: 'p1',
          userId: 'u1',
          userEmail: 'a@test.local',
          userLocale: 'en',
          caption: 'Hello',
          template: 'just_listed',
          scheduledAt: new Date('2026-07-01T11:30:00Z'),
          reminderClaimToken: 'claim-a',
        },
      ],
      markReminderSent: async () => {
        throw new Error('should not mark sent');
      },
      releaseReminderClaim: async (args) => {
        released.push(`${args.postId}:${args.claimToken}`);
      },
      sendReminder: async () => {
        throw new Error('resend down');
      },
    };

    await expect(runMarketingReminderSweep(deps)).rejects.toThrow(
      'resend down',
    );
    expect(released).toEqual(['p1:claim-a']);
  });
});

describe('runMarketingReminderSweep batch isolation', () => {
  it('still sends the rest of the claimed batch after one delivery fails', async () => {
    const post = (id: string) => ({
      id,
      userId: 'u1',
      userEmail: 'a@test.local',
      userLocale: 'en',
      caption: null,
      template: 'just_listed',
      scheduledAt: new Date('2026-07-01T11:30:00Z'),
      reminderClaimToken: `claim-${id}`,
    });
    const sent: string[] = [];
    const released: string[] = [];
    await expect(
      runMarketingReminderSweep({
        now: () => new Date('2026-07-01T12:00:00Z'),
        appUrl: 'https://example.com',
        claimDuePosts: async () => [post('p1'), post('p2')],
        markReminderSent: async () => undefined,
        releaseReminderClaim: async (args) => {
          released.push(args.postId);
        },
        sendReminder: async (args) => {
          if (args.postId === 'p1') throw new Error('mailbox rejected');
          sent.push(args.postId);
          return { sent: true };
        },
      }),
    ).rejects.toThrow('mailbox rejected');
    expect(released).toEqual(['p1']);
    expect(sent).toEqual(['p2']);
  });

  it('sends the rest of the batch when a failed claim cannot be released', async () => {
    const post = (id: string) => ({
      id,
      userId: 'u1',
      userEmail: 'a@test.local',
      userLocale: 'en',
      caption: null,
      template: 'brand_card',
      scheduledAt: new Date('2026-07-01T11:30:00Z'),
      reminderClaimToken: `claim-${id}`,
    });
    const sent: string[] = [];
    await expect(
      runMarketingReminderSweep({
        now: () => new Date('2026-07-01T12:00:00Z'),
        appUrl: 'https://example.com',
        claimDuePosts: async () => [post('p1'), post('p2')],
        markReminderSent: async () => undefined,
        releaseReminderClaim: async () => {
          throw new Error('db down');
        },
        sendReminder: async ({ postId }) => {
          if (postId === 'p1') throw new Error('smtp down');
          sent.push(postId);
          return { sent: true };
        },
      }),
    ).rejects.toThrow('smtp down');
    expect(sent).toEqual(['p2']);
  });
});
