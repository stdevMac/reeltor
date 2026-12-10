// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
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
});
