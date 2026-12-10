import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { getMessages } from '@reeltor/i18n';

const mockGetCommercialBannerUrl = vi.fn();

vi.mock('@/lib/commercial-banner', () => ({
  getCommercialBannerUrl: (...args: unknown[]) => mockGetCommercialBannerUrl(...args),
}));

vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(
    async ({ locale, namespace }: { locale: 'en' | 'es-AR' | 'pt-BR'; namespace: string }) => {
      const bag = getMessages(locale)[namespace as keyof ReturnType<typeof getMessages>] as Record<
        string,
        string
      >;
      return (key: string, values?: Record<string, string>) => {
        let out = bag[key] ?? key;
        if (values) {
          for (const [k, v] of Object.entries(values)) {
            out = out.replaceAll(`{${k}}`, v);
          }
        }
        return out;
      };
    },
  ),
}));

import { CommercialTopBanner } from './commercial-top-banner';

describe('CommercialTopBanner', () => {
  afterEach(() => {
    mockGetCommercialBannerUrl.mockReset();
  });

  it('renders null (0 bytes) when COMMERCIAL_BANNER_URL is unset', async () => {
    mockGetCommercialBannerUrl.mockReturnValue(null);
    const result = await CommercialTopBanner({ locale: 'en', brand: 'Realtor' });
    expect(result).toBeNull();
  });

  it('renders localized banner copy and external CTA link when enabled', async () => {
    mockGetCommercialBannerUrl.mockReturnValue('https://hosting.example.com/es/deploy/');
    const element = await CommercialTopBanner({ locale: 'es-AR', brand: 'Acme Realty' });
    expect(element).not.toBeNull();

    const html = renderToStaticMarkup(element!);
    expect(html).toContain('data-testid="commercial-top-banner"');
    expect(html).toContain('href="https://hosting.example.com/es/deploy/"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain('Acme Realty');
    expect(html).toContain('Pedir instalación');
  });
});
