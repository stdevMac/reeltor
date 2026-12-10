// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

vi.mock('../src/app/[locale]/app/marketing/_actions', () => ({
  quickPostAction: vi.fn(),
  updateMarketingPostCaptionAction: vi.fn(),
}));

import { PostReady } from '../src/app/[locale]/app/marketing/_components/post-ready';

afterEach(() => cleanup());

function renderShell() {
  return render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <PostReady
        listings={[
          {
            id: '11111111-1111-4111-8111-111111111111',
            label: 'Demo',
            photos: [
              {
                id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                url: '/a.png',
                isTouchedUp: false,
              },
            ],
          },
        ]}
        posts={[]}
        postCredits={5}
        locale="en"
      />
    </NextIntlClientProvider>,
  );
}

describe('PostReady shell', () => {
  it('renders the post-ready command surface without legacy studio tabs', () => {
    renderShell();
    expect(screen.getByText(enMessages.marketingTab.createPost)).toBeTruthy();
    expect(screen.getByText(enMessages.marketingTab.commands.just_listed)).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Copy' })).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Flyers' })).toBeNull();
  });
});
