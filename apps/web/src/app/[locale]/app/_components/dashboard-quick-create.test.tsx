// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';

// Capture router.push so we can assert the import handoff target.
const { pushMock } = vi.hoisted(() => ({ pushMock: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: pushMock }),
}));

import { DashboardQuickCreate } from './dashboard-quick-create';

const LABELS = {
  eyebrow: 'Quick create',
  placeholder: 'Paste a Zonaprop or Bayut link…',
  submit: 'Import',
  submitting: 'Importing…',
  manualCue: 'or fill it in manually →',
  pasteTextCue: 'Or paste listing text',
  errors: {
    unsupportedSource: 'Only Zonaprop and Bayut links are supported.',
    network: 'Could not reach the site.',
    failed: 'Could not import the listing.',
    empty: 'Paste a listing URL first.',
  },
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  pushMock.mockReset();
});

function renderBar() {
  return render(<DashboardQuickCreate locale="es-AR" labels={LABELS} />);
}

describe('DashboardQuickCreate', () => {
  it('shows the empty-url error and does not navigate on a blank submit', () => {
    renderBar();
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));
    expect(screen.getByRole('alert').textContent).toContain(LABELS.errors.empty);
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('imports a pasted URL and hands off to /listings/new?importId=<id>', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ id: 'imp-42', status: 'pending' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderBar();
    fireEvent.change(screen.getByPlaceholderText(LABELS.placeholder), {
      target: { value: 'https://www.zonaprop.com.ar/propiedad-123.html' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    await waitFor(() => expect(pushMock).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/listings/import-from-url',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(pushMock).toHaveBeenCalledWith(
      '/es-AR/app/listings/new?importId=imp-42',
    );
  });

  it('surfaces the unsupported-source error from the API without navigating', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ error: 'unsupported_source' }),
    });
    vi.stubGlobal('fetch', fetchMock);

    renderBar();
    fireEvent.change(screen.getByPlaceholderText(LABELS.placeholder), {
      target: { value: 'https://example.com/not-a-listing' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Import' }));

    await waitFor(() =>
      expect(screen.getByRole('alert').textContent).toContain(
        LABELS.errors.unsupportedSource,
      ),
    );
    const alertLinks = screen.getByRole('alert').querySelectorAll('a');
    expect(alertLinks).toHaveLength(1);
    expect(alertLinks[0]?.getAttribute('href')).toBe('/es-AR/app/listings/new?tab=text');
    expect(pushMock).not.toHaveBeenCalled();
  });

  it('renders a paste listing text link pointing to /listings/new?tab=text', () => {
    renderBar();
    const link = screen.getByRole('link', { name: LABELS.pasteTextCue });
    expect(link.getAttribute('href')).toBe('/es-AR/app/listings/new?tab=text');
  });
});
