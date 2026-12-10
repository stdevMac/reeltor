// @vitest-environment happy-dom
import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { ActivationCelebration } from '@/app/[locale]/app/_components/activation-celebration';

describe('ActivationCelebration dismissal is per-user', () => {
  beforeEach(() => localStorage.clear());

  it('does not suppress user B after user A dismissed on the same browser', async () => {
    // Simulate user A dismissed the celebration on this browser
    // (current bug: global key, no userId namespace)
    localStorage.setItem('reeltor:activation-celebrated', '1');
    const { container } = render(<ActivationCelebration userId="user-B" title="t" body="b" dismissLabel="x" />);
    // With the per-user fix, user-B has no dismissal flag and should see
    // the celebration. The current global key would suppress it.
    await waitFor(() => {
      expect(container.textContent).toContain('t');
    }, { timeout: 1000 });
  });
});
