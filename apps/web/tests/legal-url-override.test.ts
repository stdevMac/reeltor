import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_PUBLIC_INSTANCE_CONFIG } from '../src/components/instance-provider';

vi.mock('next-intl/server', () => ({
  setRequestLocale: vi.fn(),
  getTranslations: async () => (key: string) => key,
}));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`redirect:${url}`);
  },
}));
vi.mock('@/lib/instance-config', () => ({
  getInstanceConfig: async () => ({
    ...DEFAULT_PUBLIC_INSTANCE_CONFIG,
    legalTermsUrl: 'https://broker.test/terms',
    legalPrivacyUrl: 'https://broker.test/privacy',
  }),
}));
vi.mock('../src/app/[locale]/(marketing)/_components/marketing-shell-nav', () => ({
  MarketingShellNav: async () => null,
}));

describe("operator's own legal documents", () => {
  it.each(['terms', 'privacy'])('/%s redirects to the configured URL', async (name) => {
    const { default: Page } = await import(`../src/app/[locale]/(marketing)/${name}/page.tsx`);
    await expect(Page({ params: Promise.resolve({ locale: 'en' }) })).rejects.toThrow(
      `redirect:https://broker.test/${name}`,
    );
  });
});
