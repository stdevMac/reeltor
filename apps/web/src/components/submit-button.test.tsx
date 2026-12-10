// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SubmitButton } from '@/components/submit-button';

let pending = false;

vi.mock('react-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-dom')>();
  return { ...actual, useFormStatus: () => ({ pending }) };
});

afterEach(() => {
  cleanup();
  pending = false;
});

describe('SubmitButton', () => {
  it('renders its children as an enabled submit button when idle', () => {
    render(
      <form>
        <SubmitButton pendingLabel="Saving">Save profile</SubmitButton>
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Save profile' });
    expect(button.getAttribute('type')).toBe('submit');
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });

  it('disables itself and swaps to the pending label while submitting', () => {
    pending = true;
    render(
      <form>
        <SubmitButton pendingLabel="Saving">Save profile</SubmitButton>
      </form>,
    );
    const button = screen.getByRole('button', { name: 'Saving' });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    expect(button.getAttribute('aria-busy')).toBe('true');
  });
});
