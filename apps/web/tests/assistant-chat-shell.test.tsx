/** @vitest-environment happy-dom */
import { describe, expect, it, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { ChatShell } from '@/components/assistant/chat-shell';
import { CONSENT_STORAGE_KEY } from '@/lib/consent';

const labels = {
  open: 'Ask',
  close: 'Close',
  placeholder: 'Type…',
  send: 'Send',
  typing: 'Typing',
  error: 'Error',
  retry: 'Retry',
  aiDisclosure: 'AI assistant',
};

describe('ChatShell a11y', () => {
  // The launcher yields the corner to the cookie banner until consent is
  // decided; these tests exercise the dialog, so decide it up front.
  beforeEach(() => window.localStorage.setItem(CONSENT_STORAGE_KEY, 'essential'));
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  });

  it('opens dialog with aria-modal and closes on escape', () => {
    render(
      <ChatShell
        labels={labels}
        onSend={vi.fn().mockResolvedValue({ answer: 'Hi', steps: [], actions: [], follow_ups: [] })}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('navigates via action button click', async () => {
    const onAction = vi.fn();
    const onSend = vi.fn().mockResolvedValue({
      answer: 'Go to settings',
      steps: [],
      actions: [{ label: 'Open Settings', href: '/en/app/settings', kind: 'navigate' as const }],
      follow_ups: [],
    });
    render(
      <ChatShell labels={labels} onSend={onSend} onActionClick={onAction} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Ask' }));
    const input = screen.getAllByPlaceholderText('Type…')[0]!;
    fireEvent.change(input, { target: { value: 'help' } });
    fireEvent.submit(input.closest('form')!);
    await screen.findByText('Go to settings');
    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    expect(onAction).toHaveBeenCalled();
  });
});

describe('ChatShell launcher positioning', () => {
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem(CONSENT_STORAGE_KEY);
  });

  it('keeps the launcher visible above mobile bottom navigation', () => {
    render(
      <ChatShell
        labels={labels}
        onSend={vi.fn().mockResolvedValue({ answer: 'Hi', steps: [], actions: [], follow_ups: [] })}
      />,
    );
    const launcher = screen.getByRole('button', { name: 'Ask' });
    expect(launcher.className).toContain(
      'bottom-[calc(76px+env(safe-area-inset-bottom))]',
    );
    expect(launcher.className).toContain('lg:bottom-6');
  });
});
