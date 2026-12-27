// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import { VideoResult } from './video-result';
import { formatLocalDate } from '@/lib/day-range';

vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
}));

function mockFetchJson(payload: Record<string, unknown>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      json: async () => payload,
    })),
  );
}

function renderResult(
  extra?: Partial<{
    timeZone: string;
    versionHistory: Array<{
      id: string;
      vibe: string;
      vibeLabel: string;
      createdAt: string;
      isCurrent: boolean;
    }>;
  }>,
) {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <VideoResult
        videoId="video-123"
        publicSlug="demo-video"
        listingId="listing-123"
        address="120 Greenwich St #PH4"
        timeZone={extra?.timeZone}
        versionHistory={
          extra?.versionHistory ?? [
            {
              id: 'video-123',
              vibe: 'cinematic',
              vibeLabel: 'Cinematic',
              createdAt: '2026-06-29T12:00:00.000Z',
              isCurrent: true,
            },
          ]
        }
        labels={{
          download: 'Download',
          copyLink: 'Copy link',
          copied: 'Copied!',
          shareWhatsApp: 'WhatsApp',
          shareEmail: 'Email',
          viewPublicPage: 'View public page',
          viewCount: 'Viewed {count} times',
          regenerateTitle: 'Want a different version?',
          regenerateButton: 'Generate New Version',
          versionHistory: 'Version history',
          currentVersion: 'current',
          aspect16x9: '16:9',
          aspect9x16: '9:16',
          aspect1x1: '1:1',
        }}
      />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  mockFetchJson({
    masterDownloadUrl: 'blob:http://localhost/video-master',
    url9x16: null,
    url1x1: null,
    urlWhatsapp: null,
    url16x9Unbranded: null,
    publicSlug: 'demo-video',
    viewCount: 3,
    listingId: 'listing-123',
  });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('VideoResult', () => {
  it('keeps the locale in the regenerate listing link', async () => {
    renderResult();

    const link = await screen.findByRole('link', {
      name: /generate new version/i,
    });

    expect(link.getAttribute('href')).toBe('/en/app/listings/listing-123');
  });

  it('shows the WhatsApp and portal exports when the keys exist', async () => {
    mockFetchJson({
      masterDownloadUrl: 'https://cdn/master.mp4',
      url9x16: 'https://cdn/9x16.mp4',
      url1x1: 'https://cdn/1x1.mp4',
      urlWhatsapp: 'https://cdn/whatsapp.mp4',
      url16x9Unbranded: 'https://cdn/unbranded.mp4',
      whatsappCutBytes: 9_000_000,
      publicSlug: 'demo',
      viewCount: 0,
      listingId: 'l1',
    });
    renderResult();
    expect(await screen.findByRole('tab', { name: /whatsapp/i })).toBeTruthy();
    expect(await screen.findByRole('tab', { name: /portal/i })).toBeTruthy();
  });

  it('hides the WhatsApp and portal exports for a legacy render', async () => {
    mockFetchJson({
      masterDownloadUrl: 'https://cdn/master.mp4',
      url9x16: null,
      url1x1: null,
      urlWhatsapp: null,
      url16x9Unbranded: null,
      publicSlug: null,
      viewCount: 0,
      listingId: null,
    });
    renderResult();
    await screen.findByRole('tab', { name: /16:9/ });
    expect(screen.queryByRole('tab', { name: /whatsapp/i })).toBeNull();
  });

  it('formats version-history dates in the agent timezone, not the runtime zone', async () => {
    const at = '2026-09-07T20:00:00.000Z';
    renderResult({
      timeZone: 'Asia/Tokyo',
      versionHistory: [
        {
          id: 'video-123',
          vibe: 'cinematic',
          vibeLabel: 'Cinematic',
          createdAt: at,
          isCurrent: true,
        },
        {
          id: 'video-122',
          vibe: 'warm',
          vibeLabel: 'Warm',
          createdAt: at,
          isCurrent: false,
        },
      ],
    });

    await screen.findByRole('heading', { name: /version history/i });
    const tokyo = formatLocalDate('en', 'Asia/Tokyo', new Date(at));
    const utc = formatLocalDate('en', 'UTC', new Date(at));
    expect(tokyo).not.toBe(utc);
    expect(screen.getAllByText(tokyo).length).toBeGreaterThan(0);
    expect(screen.queryByText(utc)).toBeNull();
  });

  it('offers every export again after a failed load is retried', async () => {
    const ready = {
      masterDownloadUrl: 'https://cdn.test/master.mp4',
      url9x16: null,
      url1x1: null,
      urlWhatsapp: 'https://cdn.test/wa.mp4',
      url16x9Unbranded: 'https://cdn.test/portal.mp4',
      publicSlug: 'demo-video',
      viewCount: 0,
      listingId: 'listing-123',
    };
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce({ ok: false })
        .mockResolvedValue({ ok: true, json: async () => ready }),
    );
    renderResult();
    (
      await screen.findByRole('button', { name: enMessages.videoResult.retryLoad })
    ).click();
    await screen.findByRole('tab', { name: '16:9' });
    expect(screen.getAllByRole('tab')).toHaveLength(3);
  });
});
