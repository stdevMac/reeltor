// @vitest-environment happy-dom

import React from 'react';
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/link', () => ({
  default: ({
    href,
    children,
    className,
    scroll,
  }: {
    href: string;
    children: React.ReactNode;
    className?: string;
    scroll?: boolean;
  }) => (
    <a href={href} className={className} data-scroll={String(scroll)}>
      {children}
    </a>
  ),
}));

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async () => {
    const dict: Record<string, string> = {
      title: 'Inbox',
      count: '1 thread',
      pauseAll: 'Pause Realtor',
      pauseAllHint: 'Pause AI on every conversation.',
      resumeAll: 'Resume Realtor',
      resumeAllHint: 'Resume AI on every conversation.',
      pauseAllConfirm: 'Pause?',
      resumeAllConfirm: 'Resume?',
      confirm: 'Confirm',
      cancel: 'Cancel',
      searchLabel: 'Search conversations',
      searchPlaceholder: 'Search buyer or message...',
      filterAria: 'Filter conversations by status',
      filterAll: 'All',
      moreFilters: 'More filters',
      empty: 'No conversations yet.',
      'filterMode.needs_agent': 'Needs agent',
      'filterMode.auto': 'AI replying',
      'filterMode.taken_over': "You're handling",
      'filterMode.paused': 'Paused',
      'filterMode.opted_out': 'Opted out',
      'channel.whatsapp': 'WhatsApp',
      'channel.web': 'Web',
      'mode.auto': 'AI replying',
      'who.reeltorAi': 'Realtor AI',
      'who.you': 'You',
      'media.voice': 'Voice message',
    };
    return (key: string, values?: Record<string, unknown>) => {
      if (key === 'count') return `${values?.count ?? 0} thread`;
      return dict[key] ?? key;
    };
  },
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUserCached: vi.fn(async () => ({ id: 'user-1' })),
}));

vi.mock('@/lib/cached-profile', () => ({
  getAgentProfileCached: vi.fn(async () => ({ slug: 'emily-chen' })),
}));

vi.mock('@/lib/public-url', () => ({
  publicProfileUrlAbsolute: () => 'https://example.test/u/emily-chen',
}));

vi.mock('@/lib/paired-work-phone', () => ({
  getPairedWorkPhone: vi.fn(async () => null),
}));

vi.mock('next/headers', () => ({
  cookies: vi.fn(async () => ({ has: () => false })),
}));

vi.mock('../src/app/[locale]/app/inbox/_actions', () => ({
  pauseAllAction: vi.fn(),
  resumeAllAction: vi.fn(),
  clearDemoThreadAction: vi.fn(),
}));

vi.mock('../src/app/[locale]/app/inbox/_demo-cookie', () => ({
  demoClearedCookieKey: (userId: string) => `demo-cleared:${userId}`,
}));

vi.mock('../src/app/[locale]/app/inbox/_components/pause-all-button', () => ({
  PauseAllButton: ({ className, labels }: { className?: string; labels: { pauseAll: string } }) => (
    <button className={className}>{labels.pauseAll}</button>
  ),
}));

vi.mock('../src/app/[locale]/app/inbox/_components/clear-demo-button', () => ({
  ClearDemoButton: ({ label }: { label: string }) => <button type="button">{label}</button>,
}));

vi.mock('../src/app/[locale]/app/inbox/_components/filter-overflow', () => ({
  FilterOverflow: ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div>
      <button>{label}</button>
      {children}
    </div>
  ),
}));

vi.mock('../src/app/[locale]/app/settings/_components/copy-link', () => ({
  CopyLink: () => null,
}));

vi.mock('@/lib/threads', () => ({
  INBOX_PAGE_SIZE: 30,
  INBOX_MAX_PAGE_SIZE: 100,
  INBOX_MAX_OFFSET: 5_000,
  countPausedConversations: vi.fn(async () => ({ auto: 1, paused: 0 })),
  getConversationModeCounts: vi.fn(async () => ({
    all: 1,
    needs_agent: 0,
    auto: 1,
    auto_answered: 1,
    taken_over: 0,
    paused: 0,
    opted_out: 0,
  })),
  listConversationsPageForAgent: vi.fn(async () => ({
    items: [
      {
        id: 'conversation-1',
        userId: 'user-1',
        listingId: 'listing-1',
        buyerJid: '12125550100@s.whatsapp.net',
        buyerName: 'Marisol Rivera',
        buyerLocale: 'en',
        channel: 'whatsapp',
        pendingContact: false,
        mode: 'auto',
        isDemo: false,
        lastMessageAt: new Date('2026-06-22T14:23:47.775Z'),
        replyToken: null,
        lastEscalatedAt: null,
        pendingViewingOffer: null,
        createdAt: new Date('2026-06-22T14:23:47.775Z'),
        listingSlug: 'water-street',
        listingTitle: 'Water St, Dumbo',
        lastMessagePreview: 'Saw your post - open to coming this weekend?',
        lastMessageDirection: 'in',
        lastMessageAiMeta: null,
        aiCreditCount: 0,
        unread: false,
        shownMode: 'auto',
      },
    ],
    hasMore: false,
    nextOffset: null,
  })),
  listConversationsForAgent: vi.fn(async () => [
    {
      id: 'conversation-1',
      userId: 'user-1',
      listingId: 'listing-1',
      buyerJid: '12125550100@s.whatsapp.net',
      buyerName: 'Marisol Rivera',
      buyerLocale: 'en',
      channel: 'whatsapp',
      pendingContact: false,
      mode: 'auto',
      isDemo: false,
      lastMessageAt: new Date('2026-06-22T14:23:47.775Z'),
      replyToken: null,
      lastEscalatedAt: null,
      pendingViewingOffer: null,
      createdAt: new Date('2026-06-22T14:23:47.775Z'),
      listingSlug: 'water-street',
      listingTitle: 'Water St, Dumbo',
      lastMessagePreview: 'Saw your post - open to coming this weekend?',
      lastMessageDirection: 'in',
      lastMessageAiMeta: null,
      aiCreditCount: 0,
      unread: false,
    },
  ]),
  maybeSeedDemoThreadFailureSoft: vi.fn(async () => undefined),
}));

vi.mock('@/lib/instance-config', () => ({
  getInstanceConfig: vi.fn(async () => ({
    productName: 'Realtor',
    capabilities: { ai: true, messaging: { whatsapp: 'evolution' } },
  })),
}));

describe('Inbox mobile row layout', () => {
  it('keeps the message preview readable before the status badge on narrow screens', async () => {
    const { default: InboxPage } = await import('../src/app/[locale]/app/inbox/page');

    render(
      await InboxPage({
        params: Promise.resolve({ locale: 'en' }),
        searchParams: Promise.resolve({}),
      }),
    );

    const row = screen.getByRole('link', { name: /Marisol Rivera/i });
    expect(row.className).toContain('grid-cols-[44px_minmax(0,1fr)]');
    expect(row.className).toContain('sm:grid-cols-[44px_1fr_auto]');

    const preview = screen.getByText(/Saw your post/);
    expect(preview.className).toContain('line-clamp-2');
    expect(preview.className).toContain('sm:line-clamp-1');

    const status = within(row).getByText('AI replying');
    expect(status.className).toContain('col-start-2');
    expect(status.className).toContain('sm:col-start-3');
  });
});
