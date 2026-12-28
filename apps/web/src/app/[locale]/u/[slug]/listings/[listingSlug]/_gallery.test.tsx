// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@reeltor/i18n/messages/en.json';
import * as gallery from './_gallery';

afterEach(() => cleanup());

it('filters by room after a later photo was open', () => {
  const Gallery = Object.values(gallery).find((x) => typeof x === 'function') as React.ComponentType<Record<string, unknown>>;
  const photos = Array.from({ length: 8 }, (_, i) => ({
    id: `p${i}`,
    url: `https://x.test/${i}.jpg`,
    caption: `Photo ${i}`,
    roomTag: i < 2 ? 'kitchen' : 'bedroom',
  }));
  const labels = { openLabel: 'Open', closeLabel: 'Close', prevLabel: 'Prev', nextLabel: 'Next', allFilterLabel: 'All', roomTagLabels: { kitchen: 'Kitchen', bedroom: 'Bedroom' } };
  render(
    <NextIntlClientProvider locale="en" messages={en as never}>
      <Gallery photos={photos} titleFallback="Home" labels={labels} />
    </NextIntlClientProvider>,
  );
  fireEvent.click(screen.getAllByAltText('Photo 7')[0]!);
  fireEvent.click(screen.getByText('Close'));
  fireEvent.click(screen.getByText(/Kitchen/));
  expect(screen.getAllByAltText('Photo 0').length).toBeGreaterThan(0);
  expect(screen.queryByAltText('Photo 7')).toBeNull();
});
