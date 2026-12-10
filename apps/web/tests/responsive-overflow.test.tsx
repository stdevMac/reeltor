// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { DemoCta } from '@/components/public/demo-cta';
import { HeroChat } from '@/app/[locale]/(marketing)/_components/hero-chat';
import { MemberRow, type MemberRowData } from '@/app/[locale]/app/team/_components/member-row';
import {
  TeamActivitySurfaces,
  type TeamActivityRow,
} from '@/app/[locale]/app/team/_components/team-activity-surfaces';
import TeamLoading from '@/app/[locale]/app/team/loading';
// Relative catalog imports so worktree branch messages resolve correctly.
import enMessages from '../../../packages/i18n/src/messages/en.json' with { type: 'json' };
import esARMessages from '../../../packages/i18n/src/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '../../../packages/i18n/src/messages/pt-BR.json' with { type: 'json' };

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: vi.fn(), success: vi.fn() }),
}));
vi.mock('@/app/[locale]/app/team/_actions', () => ({
  changeRoleAction: vi.fn(),
  setCapsAction: vi.fn(),
  removeMemberAction: vi.fn(),
  setAvailabilityAction: vi.fn(),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});
const demoProps = {
  rotatingMessages: [
    'Live demo — chat with the AI like a buyer would on a real listing page.',
  ],
  getYourOwnLabel: 'Get your own AI agent',
  getYourOwnHref: '/en/sign-up?intent=golive&via=demo-web',
  tryWhatsAppLabel: 'Try it on WhatsApp',
  tryWhatsAppHref: 'https://wa.me/15551234567?text=hi' as string | null,
  bookDemoLabel: 'Book a guided demo call',
  bookDemoHref: 'https://cal.com/reeltor' as string | null,
  listingHrefBase: '/en/demo',
};

const heroProps = {
  agentName: 'Ana',
  context: 'Palermo loft',
  buyer: 'Is the loft available this weekend for a viewing?',
  command: 'Hold Saturday 11:00 if the buyer confirms WhatsApp',
  agentReply: 'Yes — I can hold Saturday at 11.',
  ts: '10:42',
  channelLabel: 'WhatsApp',
  liveLabel: 'Live',
  commandFromLabel: 'Realtor → Ana',
  replyToBuyerLabel: 'Replying to buyer',
  outcomeBadge: 'Viewing held',
};

/**
 * Approximate a viewport by sizing the container. happy-dom does not fully
 * layout like a browser, so we assert structural overflow-safety classes and
 * that primary CTAs remain in the DOM (reachable) at narrow widths.
 */
function mountAtWidth(ui: React.ReactElement, width: number) {
  const host = document.createElement('div');
  host.style.width = `${width}px`;
  host.style.maxWidth = `${width}px`;
  host.style.overflow = 'auto';
  document.body.appendChild(host);
  const result = render(ui, { container: host });
  return {
    ...result,
    host,
    cleanupHost: () => {
      result.unmount();
      host.remove();
    },
  };
}

describe('responsive overflow safety (320–1440)', () => {
  for (const width of [320, 360, 390, 768, 1440]) {
    it(`DemoCta keeps primary CTAs reachable at ${width}px and wraps safely`, () => {
      const { host, getByTestId, cleanupHost } = mountAtWidth(
        <DemoCta {...demoProps} />,
        width,
      );
      try {
        const root = getByTestId('demo-cta');
        expect(root.className).toMatch(/overflow-x-clip|max-w-\[100vw\]/);
        // Message row + actions can stack on the smallest breakpoint.
        const inner = root.firstElementChild?.nextElementSibling as HTMLElement;
        expect(inner.className).toMatch(/flex-col|sm:flex-row/);
        // Primary conversion CTAs stay in the tree (not display:none).
        expect(getByTestId('demo-cta-get-yours')).toBeTruthy();
        expect(getByTestId('demo-cta-wa')).toBeTruthy();
        // Book is tertiary and may hide below sm — assert class presence.
        const book = getByTestId('demo-cta-book');
        expect(book.className).toMatch(/hidden/);
        expect(book.className).toMatch(/sm:inline-flex/);
        // Structural min-w-0 on flex children prevents classic flex overflow.
        expect(root.innerHTML).toMatch(/min-w-0/);
        void host;
      } finally {
        cleanupHost();
      }
    });

    it(`HeroChat contains decorative halo overflow at ${width}px`, () => {
      const { getByTestId, cleanupHost } = mountAtWidth(
        <HeroChat {...heroProps} />,
        width,
      );
      try {
        const root = getByTestId('hero-chat');
        expect(root.className).toMatch(/overflow-x-clip/);
        expect(root.className).toMatch(/min-w-0/);
        // Halo is aria-hidden decoration only.
        const halo = root.querySelector('[aria-hidden="true"]');
        expect(halo).toBeTruthy();
        expect(halo?.className).toMatch(/pointer-events-none/);
      } finally {
        cleanupHost();
      }
    });
  }

  it('raises muted hero labels toward AA-friendly neutral-300 on dark surfaces', () => {
    const { container, cleanupHost } = mountAtWidth(<HeroChat {...heroProps} />, 390);
    try {
      // Previously neutral-400 on dark canvas failed contrast for small caps.
      expect(container.innerHTML).toMatch(/text-neutral-300/);
      expect(container.innerHTML).toMatch(/text-sand-100/);
    } finally {
      cleanupHost();
    }
  });

  it('DemoCta respects prefers-reduced-motion (no rotation timer thrash)', () => {
    vi.stubGlobal(
      'matchMedia',
      vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('prefers-reduced-motion'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        addListener: vi.fn(),
        removeListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    );
    const { getByText, cleanupHost } = mountAtWidth(<DemoCta {...demoProps} />, 320);
    try {
      expect(
        getByText('Live demo — chat with the AI like a buyer would on a real listing page.'),
      ).toBeTruthy();
    } finally {
      cleanupHost();
    }
  });
});

// ---------------------------------------------------------------------------
// RESP-01: Team management usable on narrow phones (320 / 360 / 375 / 390)
// Cap grid, full-width Save, activity cards/table split, stacked activity
// metrics (no 3-col uppercase tracking), loading skeleton, and wrap-safe
// long strings — structural assertions (happy-dom).
// ---------------------------------------------------------------------------

const longMember: MemberRowData = {
  userId: 'm-long',
  name: 'María José de la Concepción Fernández-Rodríguez',
  email: 'maria.jose.de.la.concepcion.fernandez@brokerage-with-a-very-long-domain.com.ar',
  role: 'agent',
  isOwner: false,
  acceptingLeads: true,
  caps: { video: 2, message: 800, touchup: 25 },
  usage: { video: 1, message: 120, touchup: 3 },
};

const activityRows: TeamActivityRow[] = [
  {
    userId: 'a1',
    name: 'María José de la Concepción Fernández-Rodríguez',
    isActive: false,
    activity: { activeListings: 12, leads: 34 },
    usage: { video: 1 },
    caps: { video: 2 },
  },
];

function wrapMember(ui: React.ReactElement, locale = 'en', messages = enMessages) {
  return (
    <NextIntlClientProvider locale={locale} messages={messages as never}>
      {ui}
    </NextIntlClientProvider>
  );
}

function activityLabels(messages: typeof enMessages) {
  return {
    listings: messages.team.activity.listings,
    leads: messages.team.activity.leads,
    videos: messages.team.activity.videos,
    agent: messages.team.activity.agent,
    former: messages.team.activity.former,
  };
}

function assertNoFixedW96(html: string) {
  expect(html.includes('w-96')).toBe(false);
}

function assertNoUnbreakableThreeControlRow(html: string) {
  expect(html.includes('w-[72px]')).toBe(false);
  expect(html.includes('flex items-end gap-2')).toBe(false);
}

describe('RESP-01 Team management narrow layouts (320/360/375/390)', () => {
  for (const width of [320, 360, 375, 390] as const) {
    it(`MemberRow cap controls are a 2-col / sm:4-col grid with full-width Save at ${width}px`, () => {
      const { host, cleanupHost } = mountAtWidth(
        wrapMember(
          <MemberRow
            member={longMember}
            isSelf={false}
            reassignTargets={[]}
            canManageManagers={false}
          />,
        ),
        width,
      );
      try {
        const caps = host.querySelector('[data-testid="team-cap-controls"]') as HTMLElement;
        expect(caps).toBeTruthy();
        expect(caps.classList.contains('grid')).toBe(true);
        expect(caps.className.split(/\s+/)).toEqual(
          expect.arrayContaining(['grid-cols-2', 'sm:grid-cols-4']),
        );

        const save = screen.getByTestId('team-cap-save');
        expect(save.classList.contains('w-full')).toBe(true);
        expect(save.className.split(/\s+/)).toEqual(
          expect.arrayContaining(['col-span-2', 'sm:col-span-1', 'self-end']),
        );
        expect(save.className.split(/\s+/)).toEqual(
          expect.arrayContaining(['min-h-[44px]', 'sm:min-h-0']),
        );

        const inputs = caps.querySelectorAll('input[type="number"]');
        expect(inputs.length).toBe(3);
        for (const input of inputs) {
          expect(input.className.split(/\s+/)).toEqual(
            expect.arrayContaining(['min-h-[44px]', 'sm:min-h-0']),
          );
        }

        const capLabels = caps.querySelectorAll('label > span');
        expect(capLabels.length).toBe(3);
        for (const label of capLabels) {
          expect(label.classList.contains('sr-only')).toBe(false);
          expect(label.classList.contains('break-words')).toBe(true);
        }

        assertNoFixedW96(host.innerHTML);
        assertNoUnbreakableThreeControlRow(host.innerHTML);

        const nameEl = screen.getByText(longMember.name);
        expect(
          nameEl.classList.contains('break-words') ||
            nameEl.classList.contains('break-all'),
        ).toBe(true);
        const emailEl = screen.getByText(longMember.email);
        expect(
          emailEl.classList.contains('break-words') ||
            emailEl.classList.contains('break-all'),
        ).toBe(true);
        expect(host.querySelector('.min-w-0')).toBeTruthy();
      } finally {
        cleanupHost();
      }
    });
  }

  it('TeamLoading skeleton has six pool tiles, roster rows, and no fixed w-96', () => {
    const { host, cleanupHost } = mountAtWidth(<TeamLoading />, 320);
    try {
      const root = host.querySelector('[data-testid="team-loading"]') as HTMLElement;
      expect(root).toBeTruthy();

      const pool = host.querySelector('[data-testid="team-loading-pool"]') as HTMLElement;
      expect(pool).toBeTruthy();
      expect(pool.className.split(/\s+/)).toEqual(
        expect.arrayContaining(['grid-cols-2', 'sm:grid-cols-3']),
      );
      expect(pool.querySelectorAll('[data-testid="team-loading-pool-tile"]').length).toBe(6);

      const roster = host.querySelector('[data-testid="team-loading-roster"]') as HTMLElement;
      expect(roster).toBeTruthy();
      const rows = roster.querySelectorAll('[data-testid="team-loading-member"]');
      expect(rows.length).toBeGreaterThanOrEqual(3);
      const firstRow = rows[0] as HTMLElement;
      expect(firstRow.innerHTML.includes('grid-cols-2')).toBe(true);
      expect(firstRow.innerHTML.includes('sm:grid-cols-4')).toBe(true);

      assertNoFixedW96(host.innerHTML);
    } finally {
      cleanupHost();
    }
  });

  it('renders production activity cards/table with stacked metrics (not 3-col grid)', () => {
    const { host, cleanupHost } = mountAtWidth(
      <TeamActivitySurfaces rows={activityRows} labels={activityLabels(enMessages)} />,
      320,
    );
    try {
      const cards = host.querySelector('[data-testid="team-activity-cards"]') as HTMLElement;
      const table = host.querySelector('[data-testid="team-activity-table"]') as HTMLElement;
      expect(cards).toBeTruthy();
      expect(table).toBeTruthy();
      expect(cards.classList.contains('sm:hidden')).toBe(true);
      expect(table.classList.contains('hidden')).toBe(true);
      expect(table.classList.contains('sm:block')).toBe(true);
      expect(table.className.includes('min-w-[460px]')).toBe(false);
      expect(host.innerHTML.includes('w-96')).toBe(false);

      const metrics = host.querySelector(
        '[data-testid="team-activity-metrics"]',
      ) as HTMLElement;
      expect(metrics).toBeTruthy();
      expect(metrics.classList.contains('space-y-2')).toBe(true);
      expect(metrics.className.includes('grid-cols-3')).toBe(false);
      const metricRows = metrics.querySelectorAll(':scope > div');
      expect(metricRows.length).toBe(3);
      for (const row of metricRows) {
        expect(row.classList.contains('flex')).toBe(true);
        expect(row.querySelector('dt')).toBeTruthy();
        expect(row.querySelector('dd')).toBeTruthy();
      }

      expect(cards.textContent).toContain(enMessages.team.activity.former);
      expect(table.textContent).toContain(enMessages.team.activity.former);
      expect(cards.textContent).toContain(enMessages.team.activity.listings);
    } finally {
      cleanupHost();
    }
  });

  it('renders localized former suffix on both activity surfaces (en / es-AR / pt-BR)', () => {
    const catalogs = [
      ['en', enMessages, ' (former)'] as const,
      ['es-AR', esARMessages, ' (ex)'] as const,
      ['pt-BR', ptBRMessages, ' (ex)'] as const,
    ];

    for (const [locale, messages, expected] of catalogs) {
      expect(messages.team.activity.former).toBe(expected);
      const { host, cleanupHost } = mountAtWidth(
        <TeamActivitySurfaces
          rows={activityRows}
          labels={activityLabels(messages as typeof enMessages)}
        />,
        320,
      );
      try {
        const expectedName = `${activityRows[0]!.name}${expected}`;
        expect(host.querySelector('[data-testid="team-activity-cards"]')?.textContent).toContain(
          expectedName,
        );
        expect(host.querySelector('[data-testid="team-activity-table"]')?.textContent).toContain(
          expectedName,
        );
        expect(host.textContent).toContain(messages.team.activity.listings);
        void locale;
      } finally {
        cleanupHost();
      }
    }
  });

  it('page wires TeamActivitySurfaces (minimal source guard)', async () => {
    const { readFileSync } = await import('node:fs');
    const { resolve } = await import('node:path');
    const pageSrc = readFileSync(
      resolve(process.cwd(), 'src/app/[locale]/app/team/page.tsx'),
      'utf8',
    );
    expect(pageSrc.includes('TeamActivitySurfaces')).toBe(true);
    expect(pageSrc.includes("t('activity.former')")).toBe(true);
    expect(pageSrc.includes("'(former)'")).toBe(false);
  });
});
