// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

const replace = vi.fn();
let requestedTab = 'publishing';
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace }),
  usePathname: () => '/en/app/listings/sample-1',
  useSearchParams: () => new URLSearchParams(`tab=${requestedTab}`),
}));

import { ListingTabs, type ListingTab } from '../src/app/[locale]/app/listings/[id]/_components/listing-tabs';

afterEach(() => { cleanup(); replace.mockReset(); requestedTab = 'publishing'; });

const allTabs: ListingTab[] = [
  { id: 'overview', label: 'Overview', content: <p>Overview content</p> },
  { id: 'photos', label: 'Photos', content: <p>Photos content</p> },
  { id: 'video', label: 'Video', content: <p>Video content</p> },
  { id: 'details', label: 'Details', content: <p>Mutation details</p> },
  { id: 'publishing', label: 'Publishing', content: <p>Publish controls</p> },
  { id: 'leads', label: 'Leads', content: <p>Refresh matches</p> },
  { id: 'activity', label: 'Activity', content: <p>Analytics</p> },
];

describe('ListingTabs allowed-tab normalization', () => {
  it('normalizes a disallowed deep link to Overview for the sample journey', async () => {
    render(<ListingTabs tabs={allTabs.slice(0, 3)} ariaLabel="Property sections" />);
    expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual(['Overview', 'Photos', 'Video']);
    expect(screen.queryByText('Publish controls')).toBeNull();
    expect(screen.queryByText('Refresh matches')).toBeNull();
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/en/app/listings/sample-1?tab=overview', { scroll: false }));
  });

  it('keeps the complete real-listing tab journey unchanged', () => {
    requestedTab = 'publishing';
    render(<ListingTabs tabs={allTabs} ariaLabel="Property sections" />);
    expect(screen.getAllByRole('tab')).toHaveLength(7);
    expect(screen.getByText('Publish controls')).toBeTruthy();
  });

  it('follows a link that only changes ?tab= while the page stays open', () => {
    requestedTab = 'overview';
    const tabs = <ListingTabs tabs={allTabs} ariaLabel="Property sections" />;
    const { rerender } = render(tabs);
    requestedTab = 'photos';
    rerender(<ListingTabs tabs={allTabs} ariaLabel="Property sections" />);
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Photos');
    expect(screen.getByText('Photos content')).toBeTruthy();
  });

  it('keeps a clicked tab selected while the URL catches up', () => {
    requestedTab = 'overview';
    const { rerender } = render(<ListingTabs tabs={allTabs} ariaLabel="Property sections" />);
    fireEvent.click(screen.getByRole('tab', { name: 'Video' }));
    rerender(<ListingTabs tabs={allTabs} ariaLabel="Property sections" />);
    expect(screen.getByRole('tab', { selected: true }).textContent).toBe('Video');
  });
});
