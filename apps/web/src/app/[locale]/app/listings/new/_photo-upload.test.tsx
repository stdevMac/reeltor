// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { PhotoUpload } from './_photo-upload';

vi.mock('next/image', () => ({
  // Test double for next/image; the real optimizer is irrelevant under happy-dom.
  // eslint-disable-next-line @next/next/no-img-element
  default: (props: Record<string, unknown>) => <img alt="" src={String(props.src)} />,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('submits each uploaded key with its matching one-time intent', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === '/api/upload-url') {
      return new Response(JSON.stringify({
        key: 'uploads/u1/new.jpg',
        url: 'https://r2.example.test/put',
        intentToken: '11111111-1111-4111-8111-111111111111',
      }), { status: 200 });
    }
    return new Response(null, { status: 200 });
  }));
  const { container } = render(<PhotoUpload labels={{
    dropHint: 'Drop', uploading: 'Uploading', remove: 'Remove',
    tooLarge: 'Large', unsupportedType: 'Type', tooMany: 'Many', uploadFailed: 'Failed',
  }} />);

  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [new File(['photo'], 'new.jpg', { type: 'image/jpeg' })] },
  });

  await waitFor(() => {
    expect(container.querySelector('input[name="photoKeys"]')).toBeTruthy();
  });
  expect((container.querySelector('input[name="photoKeys"]') as HTMLInputElement).value)
    .toBe('uploads/u1/new.jpg');
  expect((container.querySelector('input[name="photoIntentTokens"]') as HTMLInputElement).value)
    .toBe('11111111-1111-4111-8111-111111111111');
});

it('reports busy until the storage upload settles', async () => {
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:photo');
  let finishPut!: () => void;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    if (String(input) === '/api/upload-url') {
      return Response.json({ key: 'k', url: 'https://r2.example.test/put', intentToken: 't' });
    }
    await new Promise<void>((resolve) => { finishPut = resolve; });
    return new Response(null, { status: 200 });
  }));
  const onBusyChange = vi.fn();
  const { container } = render(<PhotoUpload onBusyChange={onBusyChange} labels={{
    dropHint: 'Drop', uploading: 'Uploading', remove: 'Remove',
    tooLarge: 'Large', unsupportedType: 'Type', tooMany: 'Many', uploadFailed: 'Failed',
  }} />);
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [new File(['photo'], 'new.jpg', { type: 'image/jpeg' })] },
  });
  await waitFor(() => expect(finishPut).toBeTypeOf('function'));
  expect(onBusyChange).toHaveBeenLastCalledWith(true);
  finishPut();
  await waitFor(() => expect(onBusyChange).toHaveBeenLastCalledWith(false));
});

it('explains why a HEIC photo cannot be used instead of failing the upload', async () => {
  const fetchMock = vi.fn();
  vi.stubGlobal('fetch', fetchMock);
  const { container, findByText } = render(<PhotoUpload labels={{
    dropHint: 'Drop', uploading: 'Uploading', remove: 'Remove',
    tooLarge: 'Large', unsupportedType: 'Type', tooMany: 'Many', uploadFailed: 'Failed',
  }} />);
  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: { files: [new File(['photo'], 'IMG_1.HEIC', { type: '' })] },
  });
  expect(await findByText('Type')).toBeTruthy();
  expect(fetchMock).not.toHaveBeenCalled();
});
