// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { ImportPhotosWait, useImportPhotosWait } from '../_import-photos-wait';
import { ImportPhotos } from './_import-photos';

// next/image pulls in the Next image loader machinery; for this unit we only
// care that an <img> with the resolved src is rendered.
vi.mock('next/image', () => ({
  default: (props: { src: string; alt?: string }) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={props.src} alt={props.alt ?? ''} />
  ),
}));

const LABELS = {
  downloading: 'Downloading __downloaded__/__total__',
  done: '__count__ photos ready',
  partial: '__downloaded__ of __total__',
  failed: 'Failed',
  failedHint: 'hint',
};

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('ImportPhotos — hydrate on mount', () => {
  it('fetches + renders photos even when the import is ALREADY terminal (revisit case)', async () => {
    // Regression: the server only passes `photoStatus` (no photo list). On a
    // revisited, already-'done' import the component used to early-return
    // before polling and render an empty "0 photos ready" grid even though the
    // photos were in R2. It must fetch on mount regardless of terminal status.
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        photoStatus: 'done',
        total: 2,
        downloaded: 2,
        photos: [
          { r2Key: 'a', url: 'https://cdn.example.com/a.jpg' },
          { r2Key: 'b', url: 'https://cdn.example.com/b.jpg' },
        ],
      }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <ImportPhotos importId="imp-1" initialPhotoStatus="done" labels={LABELS} />,
    );

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/api/listings/import-from-url/imp-1/photos',
      ),
    );
    await waitFor(() => expect(screen.getByText('2 photos ready')).toBeTruthy());
    expect(container.querySelectorAll('img')).toHaveLength(2);
  });

  it('renders nothing when there is genuinely no photo phase', async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ photoStatus: null, total: 0, downloaded: 0, photos: [] }),
    });
    vi.stubGlobal('fetch', fetchMock);

    const { container } = render(
      <ImportPhotos importId="imp-1" initialPhotoStatus={null} labels={LABELS} />,
    );
    // Stays empty (null render) — no status chip, no grid.
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(container.querySelector('section')).toBeNull();
  });
});

it.each([
  ['downloading', true],
  ['done', false],
])('holds the form back while photos are %s: %s', async (photoStatus, waiting) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ photoStatus, total: 3, downloaded: 1, photos: [] }),
  }));
  const Form = () => <button disabled={useImportPhotosWait().waiting}>Create</button>;
  render(
    <ImportPhotosWait>
      <ImportPhotos importId="imp-1" initialPhotoStatus="downloading" labels={LABELS} />
      <Form />
    </ImportPhotosWait>,
  );
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>('button').disabled).toBe(waiting),
  );
});
