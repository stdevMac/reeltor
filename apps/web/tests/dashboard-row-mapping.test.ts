import { describe, expect, it, vi } from 'vitest';

vi.mock('@/auth', () => ({ auth: vi.fn(async () => null) }));
vi.mock('next-intl/navigation', () => ({ createNavigation: () => ({}) }));
import { toBellNotification } from '../src/app/[locale]/app/layout';
import { channelLabelKey } from '../src/app/[locale]/app/inbox/page';

describe('dashboard row mapping', () => {
  it('carries the match count to the bell', () => {
    const row = {
      id: 'n1',
      kind: 'lead_matches_listing',
      data: { count: 3, listingId: 'l1' },
      createdAt: new Date(0),
      readAt: null,
    } as unknown as Parameters<typeof toBellNotification>[0];
    expect(toBellNotification(row).data?.count).toBe(3);
  });

  it('labels each inbox thread with its own channel', () => {
    expect(['web', 'telegram', 'whatsapp'].map(channelLabelKey)).toEqual([
      'channel.web',
      'channel.telegram',
      'channel.whatsapp',
    ]);
  });
});
