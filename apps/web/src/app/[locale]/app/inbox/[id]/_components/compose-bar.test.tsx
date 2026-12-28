// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ComposeBar, type ComposeBarLabels } from './compose-bar';

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    refresh: vi.fn(),
  }),
}));

const labels: ComposeBarLabels = {
  placeholder: 'Type a message...',
  send: 'Send',
  sending: 'Sending...',
  notPaired: 'WhatsApp is not paired.',
  notPairedLink: 'Connect WhatsApp',
  optedOut: 'This buyer has opted out.',
  aiPausedToast: 'AI replies are paused.',
  sendFailed: "Couldn't send. Try again.",
  channelOff: 'This channel is off.',
  outsideWindow:
    "This contact hasn't messaged in 24 hours, so free-form WhatsApp is closed.",
  needsTemplate:
    'Re-engage needs an approved WhatsApp template — free-form send is blocked.',
  attach: 'Attach file',
  record: 'Record voice note',
  recording: 'Recording...',
  stopRecording: 'Stop recording',
  removeAttachment: 'Remove attachment',
  uploadFailed: "Couldn't upload. Try again.",
  micDenied: 'Microphone permission was denied.',
  voiceNote: 'Voice note',
  readOnlyWeb: "Anonymous visitor - you'll be able to reply once they share their WhatsApp.",
  viewerReadOnly: 'Your role is view only, so you cannot send messages.',
};

describe('ComposeBar', () => {
  afterEach(() => {
    cleanup();
  });

  it('gives the message textbox an accessible name', () => {
    render(
      <ComposeBar
        conversationId="conv_1"
        isPaired
        isOptedOut={false}
        isWebAnonymous={false}
        locale="en"
        labels={labels}
      />,
    );

    expect(
      screen.getByRole('textbox', { name: labels.placeholder }),
    ).toBeTruthy();
  });

  it('keeps the composer enabled on 2-way web chat threads', () => {
    render(
      <ComposeBar
        conversationId="conv_web"
        isPaired
        isOptedOut={false}
        isWebAnonymous
        locale="en"
        labels={labels}
      />,
    );

    expect(
      screen.getByRole('textbox', { name: labels.placeholder }),
    ).toBeTruthy();
    expect(screen.getByRole('button', { name: labels.send })).toBeTruthy();
  });

  describe('voice notes', () => {
    const stopTrack = vi.fn();
    class FakeRecorder {
      state = 'inactive';
      mimeType = 'audio/webm;codecs=opus';
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      constructor(public stream: MediaStream) {}
      start() {
        this.state = 'recording';
      }
      stop() {
        this.state = 'inactive';
        this.ondataavailable?.({ data: new Blob(['x']) });
        this.onstop?.();
      }
    }

    function setup() {
      stopTrack.mockReset();
      const fetchMock = vi.fn(async () => new Response(null, { status: 400 }));
      vi.stubGlobal('fetch', fetchMock);
      vi.stubGlobal('MediaRecorder', FakeRecorder);
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: async () => ({ getTracks: () => [{ stop: stopTrack }] }),
        },
      });
      const view = render(
        <ComposeBar
          conversationId="conv_1"
          isPaired
          isOptedOut={false}
          locale="en"
          labels={labels}
        />,
      );
      return { fetchMock, view };
    }

    afterEach(() => vi.unstubAllGlobals());

    it('uploads with the bare MIME type the allowlist accepts', async () => {
      const { fetchMock } = setup();
      fireEvent.click(screen.getByRole('button', { name: labels.record }));
      fireEvent.click(await screen.findByRole('button', { name: labels.stopRecording }));
      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
      expect(JSON.parse(String(init.body)).contentType).toBe('audio/webm');
    });

    it('releases the microphone without uploading when unmounted mid-take', async () => {
      const { fetchMock, view } = setup();
      fireEvent.click(screen.getByRole('button', { name: labels.record }));
      await screen.findByRole('button', { name: labels.stopRecording });
      view.unmount();
      expect(stopTrack).toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });
});
