// @vitest-environment happy-dom
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { VoiceUpload } from './voice-upload';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('passes the one-time voice upload intent to processing', async () => {
  const processBodies: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/api/voice-sample/upload-url') {
      return new Response(JSON.stringify({
        key: 'voice-samples/u1/sample.m4a',
        url: 'https://r2.example.test/put',
        intentToken: '11111111-1111-4111-8111-111111111111',
      }), { status: 200 });
    }
    if (url === 'https://r2.example.test/put') return new Response(null, { status: 200 });
    if (url === '/api/voice-sample/process') {
      processBodies.push(JSON.parse(String(init?.body ?? '{}')));
      return new Response(JSON.stringify({ toneSummary: 'Warm and direct.' }), {
        status: 200,
      });
    }
    return new Response(null, { status: 404 });
  }));
  const { container } = render(<VoiceUpload
    initialSummary={null}
    labels={{
      label: 'Voice', hint: 'Hint', pick: 'Pick', uploading: 'Uploading',
      processing: 'Processing', summaryLabel: 'Summary', summaryEmpty: 'Empty',
      disabled: 'Disabled',
      errors: {
        tooLarge: 'Large', unsupportedType: 'Type', uploadFailed: 'Upload failed',
        processFailed: 'Process failed', featureDisabled: 'Disabled',
      },
    }}
  />);

  fireEvent.change(container.querySelector('input[type="file"]')!, {
    target: {
      files: [new File(['voice'], 'sample.m4a', { type: 'audio/mp4' })],
    },
  });

  await waitFor(() => expect(processBodies).toHaveLength(1));
  expect(processBodies[0]).toEqual({
    key: 'voice-samples/u1/sample.m4a',
    contentType: 'audio/mp4',
    intentToken: '11111111-1111-4111-8111-111111111111',
  });
});
