/**
 * RESP-01 geometry + touch targets (Playwright).
 *
 * Renders production MemberRow + TeamActivitySurfaces (same modules TeamPage
 * mounts) with real en / es-AR / pt-BR catalogs, then measures Chromium DOM
 * geometry at 320 / 360 / 390 and desktop. Complements happy-dom structural
 * tests; skips when Playwright/Chromium is unavailable.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ refresh: () => undefined, push: () => undefined }),
}));
vi.mock('@/components/toast', () => ({
  useToast: () => ({ error: () => undefined, success: () => undefined }),
}));
vi.mock('@/app/[locale]/app/team/_actions', () => ({
  changeRoleAction: async () => ({ ok: true }),
  setCapsAction: async () => ({ ok: true }),
  removeMemberAction: async () => ({ ok: true }),
  setAvailabilityAction: async () => ({ ok: true }),
}));

import { MemberRow } from '@/app/[locale]/app/team/_components/member-row';
import { TeamActivitySurfaces } from '@/app/[locale]/app/team/_components/team-activity-surfaces';

const here = dirname(fileURLToPath(import.meta.url));
const messagesRoot = resolve(here, '../../../packages/i18n/src/messages');

type Browser = import('playwright').Browser;
type Locale = 'en' | 'es-AR' | 'pt-BR';

type TeamMessages = {
  team: {
    activity: {
      listings: string;
      leads: string;
      videos: string;
      agent: string;
      former: string;
    };
    members: {
      save: string;
    };
  };
};

function loadCatalog(locale: Locale): TeamMessages {
  return JSON.parse(readFileSync(resolve(messagesRoot, `${locale}.json`), 'utf8')) as TeamMessages;
}

const LONG_NAME = 'María José de la Concepción Fernández-Rodríguez';
const LONG_EMAIL =
  'maria.jose.de.la.concepcion.fernandez@brokerage-with-a-very-long-domain.com.ar';

const longMember = {
  userId: 'm-long',
  name: LONG_NAME,
  email: LONG_EMAIL,
  role: 'agent' as const,
  isOwner: false,
  acceptingLeads: true,
  caps: { video: 2, message: 800, touchup: 25 },
  usage: { video: 1, message: 120, touchup: 3 },
};

const activityRows = [
  {
    userId: 'a1',
    name: LONG_NAME,
    isActive: false as const,
    activity: { activeListings: 12, leads: 34 },
    usage: { video: 1 },
    caps: { video: 2 },
  },
];

const SHELL_CSS = `
  html, body { margin:0; padding:0; width:100%; max-width:100%; background:#0b0b0b; color:#f5f5f5; }
  .app-shell { display:flex; min-height:100dvh; width:100%; max-width:100%; padding-bottom:calc(60px + env(safe-area-inset-bottom, 0px)); }
  .app-main { flex:1; min-width:0; width:100%; max-width:1280px; margin:0 auto; padding:2.5rem 1.5rem; }
  .tab-bar { position:fixed; inset-inline:0; bottom:0; z-index:50; display:flex; height:60px; border-top:1px solid rgba(255,255,255,0.06); background:rgba(11,11,11,0.95); }
  .tab-bar span { flex:1; display:flex; align-items:center; justify-content:center; font-size:10px; color:#a3a3a3; }
`;

function buildProductionTreeHtml(locale: Locale): string {
  const messages = loadCatalog(locale);
  const labels = {
    listings: messages.team.activity.listings,
    leads: messages.team.activity.leads,
    videos: messages.team.activity.videos,
    agent: messages.team.activity.agent,
    former: messages.team.activity.former,
  };
  const stressLabels = {
    ...labels,
    listings:
      locale === 'es-AR'
        ? `${labels.listings} activas del mes`
        : locale === 'pt-BR'
          ? `${labels.listings} ativas do mês`
          : labels.listings,
    leads:
      locale === 'es-AR'
        ? `${labels.leads} calientes`
        : locale === 'pt-BR'
          ? `${labels.leads} quentes`
          : labels.leads,
    videos:
      locale === 'es-AR'
        ? `${labels.videos} generados`
        : locale === 'pt-BR'
          ? `${labels.videos} gerados`
          : labels.videos,
  };

  const content = createElement(
    'div',
    {
        className: 'app-shell',
        'data-testid': 'team-resp01-production',
        'data-locale': locale,
      },
      createElement(
        'div',
        { className: 'app-main min-w-0' },
        createElement(
          'h1',
          { className: 'break-words text-[28px] font-semibold tracking-tight' },
          'Inmobiliaria Concepción & Asociados del Río de la Plata S.A.',
        ),
        createElement(
          'section',
          { className: 'mt-10 min-w-0', 'aria-label': 'members' },
          createElement(MemberRow, {
            member: longMember,
            isSelf: false,
            reassignTargets: [],
            canManageManagers: false,
          }),
        ),
        createElement(
          'section',
          { className: 'mt-12 min-w-0', 'aria-label': 'activity' },
          createElement(TeamActivitySurfaces, {
            rows: activityRows,
            labels: stressLabels,
          }),
        ),
      ),
      createElement(
        'nav',
        { className: 'tab-bar', 'aria-label': 'Primary' },
        createElement('span', null, 'Home'),
        createElement('span', null, 'Listings'),
        createElement('span', null, 'Inbox'),
        createElement('span', null, 'Leads'),
        createElement('span', null, 'More'),
      ),
  );
  const tree = createElement(NextIntlClientProvider, {
    locale,
    messages: messages as never,
    children: content,
  });

  const body = renderToStaticMarkup(tree);
  return `<!doctype html>
<html lang="${locale}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <script src="https://cdn.tailwindcss.com"></script>
  <script>
    tailwind.config = {
      theme: { extend: { colors: { sand: { 100: '#f5e6d3', 200: '#e8d4b8', 300: '#d4be98' } } } },
    };
  </script>
  <style>${SHELL_CSS}</style>
</head>
<body>
${body}
</body>
</html>`;
}

const PHONE_WIDTHS = [320, 360, 390] as const;
const DESKTOP_WIDTHS = [768, 1280] as const;
const LOCALES: Locale[] = ['es-AR', 'pt-BR', 'en'];

describe('RESP-01 Playwright geometry (production MemberRow + TeamActivitySurfaces)', () => {
  let browser: Browser | null = null;
  let skipReason: string | null = null;

  // 120s: chromium cold-start under a full suite exceeds vitest's 10s default
  // hookTimeout; the third arg is the per-hook timeout (vitest 2.x).
  beforeAll(async () => {
    try {
      const { chromium } = await import('playwright');
      browser = await chromium.launch({ headless: true });
    } catch (err) {
      skipReason =
        err instanceof Error
          ? `Playwright/Chromium unavailable: ${err.message}`
          : 'Playwright/Chromium unavailable';
      browser = null;
    }
  }, 120_000);

  afterAll(async () => {
    await browser?.close();
  });

  for (const locale of LOCALES) {
    for (const width of PHONE_WIDTHS) {
      it(`${locale} @ ${width}px: no overflow, stacked metrics, ≥44px cap/save`, async () => {
        if (!browser) {
          expect(skipReason).toBeTruthy();
          return;
        }

        const context = await browser.newContext({
          viewport: { width, height: 900 },
          reducedMotion: 'reduce',
        });
        const page = await context.newPage();
        try {
          await page.setContent(buildProductionTreeHtml(locale), {
            waitUntil: 'networkidle',
          });
          await page.waitForFunction(() => {
            const caps = document.querySelector('[data-testid="team-cap-controls"]');
            return !!caps && getComputedStyle(caps).display === 'grid';
          });

          const report = await page.evaluate(() => {
            const doc = document.documentElement;
            const body = document.body;
            const caps = document.querySelector(
              '[data-testid="team-cap-controls"]',
            ) as HTMLElement | null;
            const save = document.querySelector(
              '[data-testid="team-cap-save"]',
            ) as HTMLElement | null;
            const inputs = caps
              ? Array.from(caps.querySelectorAll('input[type="number"]'))
              : [];
            const metrics = document.querySelector(
              '[data-testid="team-activity-metrics"]',
            ) as HTMLElement | null;
            const cards = document.querySelector(
              '[data-testid="team-activity-cards"]',
            ) as HTMLElement | null;
            const table = document.querySelector(
              '[data-testid="team-activity-table"]',
            ) as HTMLElement | null;
            const firstMetric = metrics?.firstElementChild as HTMLElement | null;

            return {
              scrollWidth: Math.max(doc.scrollWidth, body.scrollWidth),
              clientWidth: doc.clientWidth,
              production: !!document.querySelector(
                '[data-testid="team-resp01-production"]',
              ),
              saveHeight: save?.getBoundingClientRect().height ?? 0,
              inputHeights: inputs.map((el) => el.getBoundingClientRect().height),
              capsDisplay: caps ? getComputedStyle(caps).display : null,
              capsCols: caps ? getComputedStyle(caps).gridTemplateColumns : null,
              metricsCols: metrics
                ? getComputedStyle(metrics).gridTemplateColumns
                : null,
              firstMetricDisplay: firstMetric
                ? getComputedStyle(firstMetric).display
                : null,
              cardsDisplay: cards ? getComputedStyle(cards).display : null,
              tableDisplay: table ? getComputedStyle(table).display : null,
              hasDialog: !!document.querySelector('dialog'),
            };
          });

          expect(report.production).toBe(true);
          expect(report.scrollWidth).toBeLessThanOrEqual(report.clientWidth + 1);
          expect(report.cardsDisplay).not.toBe('none');
          expect(report.tableDisplay).toBe('none');
          expect(
            report.metricsCols === 'none' ||
              !report.metricsCols ||
              !report.metricsCols.includes(' '),
          ).toBe(true);
          expect(report.firstMetricDisplay).toBe('flex');
          expect(report.capsDisplay).toBe('grid');
          expect(report.capsCols?.split(' ').length).toBeGreaterThanOrEqual(2);
          expect(report.saveHeight).toBeGreaterThanOrEqual(43);
          expect(report.inputHeights.length).toBe(3);
          for (const h of report.inputHeights) {
            expect(h).toBeGreaterThanOrEqual(43);
          }
          expect(report.hasDialog).toBe(true);

          // textContent is the raw localized catalog string; innerText would
          // reflect CSS `uppercase` and is not the source message.
          const saveText = await page
            .locator('[data-testid="team-cap-save"]')
            .evaluate((el) => (el.textContent ?? '').trim());
          const catalog = loadCatalog(locale);
          expect(saveText).toBe(catalog.team.members.save);
          // Accessible name resolves from the localized catalog label.
          const saveByRole = page.getByRole('button', {
            name: catalog.team.members.save,
          });
          expect(await saveByRole.count()).toBe(1);
          expect(await saveByRole.isVisible()).toBe(true);
        } finally {
          await context.close();
        }
      }, 45_000);
    }
  }

  for (const width of DESKTOP_WIDTHS) {
    it(`en @ ${width}px: table visible, cards hidden, denser save allowed`, async () => {
      if (!browser) {
        expect(skipReason).toBeTruthy();
        return;
      }

      const context = await browser.newContext({
        viewport: { width, height: 900 },
        reducedMotion: 'reduce',
      });
      const page = await context.newPage();
      try {
        await page.setContent(buildProductionTreeHtml('en'), {
          waitUntil: 'networkidle',
        });
        await page.waitForFunction(() => {
          const table = document.querySelector('[data-testid="team-activity-table"]');
          return !!table && getComputedStyle(table).display !== 'none';
        });

        const report = await page.evaluate(() => {
          const cards = document.querySelector(
            '[data-testid="team-activity-cards"]',
          ) as HTMLElement;
          const table = document.querySelector(
            '[data-testid="team-activity-table"]',
          ) as HTMLElement;
          const save = document.querySelector(
            '[data-testid="team-cap-save"]',
          ) as HTMLElement;
          const caps = document.querySelector(
            '[data-testid="team-cap-controls"]',
          ) as HTMLElement;
          const doc = document.documentElement;
          return {
            scrollWidth: Math.max(doc.scrollWidth, document.body.scrollWidth),
            clientWidth: doc.clientWidth,
            cardsDisplay: getComputedStyle(cards).display,
            tableDisplay: getComputedStyle(table).display,
            saveHeight: save.getBoundingClientRect().height,
            capsCols: getComputedStyle(caps).gridTemplateColumns,
          };
        });

        expect(report.scrollWidth).toBeLessThanOrEqual(report.clientWidth + 1);
        expect(report.cardsDisplay).toBe('none');
        expect(report.tableDisplay).not.toBe('none');
        expect(report.capsCols?.split(' ').length).toBeGreaterThanOrEqual(4);
        expect(report.saveHeight).toBeGreaterThan(0);
        // Desktop density: sm:min-h-0 should allow <44px.
        expect(report.saveHeight).toBeLessThan(44);
      } finally {
        await context.close();
      }
    }, 45_000);
  }

  it('minimal source guard: TeamPage composes TeamActivitySurfaces', () => {
    const pageSrc = readFileSync(
      resolve(here, '../src/app/[locale]/app/team/page.tsx'),
      'utf8',
    );
    expect(pageSrc.includes('TeamActivitySurfaces')).toBe(true);
    const surfacesSrc = readFileSync(
      resolve(
        here,
        '../src/app/[locale]/app/team/_components/team-activity-surfaces.tsx',
      ),
      'utf8',
    );
    expect(surfacesSrc.includes('grid-cols-3')).toBe(false);
    expect(surfacesSrc.includes('tracking-[0.12em]')).toBe(false);
  });
});
