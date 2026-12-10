// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { PersonalNumberForm } from './personal-number-form';

afterEach(() => {
  cleanup();
});

function renderForm(savedMessage: string | null) {
  render(
    <PersonalNumberForm
      action={vi.fn()}
      defaultValue="+15551234567"
      ariaLabel="Personal WhatsApp number"
      placeholder="+15551234567"
      saveLabel="Save number"
      savingLabel="Saving..."
      hint="Private handoff number."
      errorMessage={null}
      savedMessage={savedMessage}
    />,
  );
}

describe('PersonalNumberForm', () => {
  it('announces the saved confirmation as a status message', () => {
    renderForm('Number saved.');

    expect(screen.getByRole('status').textContent).toContain('Number saved.');
  });
});
