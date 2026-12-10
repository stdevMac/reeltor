// @vitest-environment happy-dom
import { afterEach, describe, it, expect, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DeleteListingDialog } from './delete-listing-dialog';

afterEach(() => cleanup());

const labels = {
  trigger: 'Delete listing',
  title: 'Delete this listing?',
  body: 'Type the title to confirm.',
  confirm: 'Delete forever',
  cancel: 'Cancel',
  error: 'Could not delete. Please try again.',
};

// happy-dom may not implement <dialog>.showModal/close — stub them so the
// dialog content is queryable in the test (the component logic under test is
// the action handler, not the native modal behaviour).
function stubDialog() {
  if (!HTMLDialogElement.prototype.showModal) {
    HTMLDialogElement.prototype.showModal = function () {
      this.open = true;
    };
  }
  if (!HTMLDialogElement.prototype.close) {
    HTMLDialogElement.prototype.close = function () {
      this.open = false;
    };
  }
}

describe('DeleteListingDialog', () => {
  it('re-enables confirm and shows an error when the delete action rejects', async () => {
    stubDialog();
    const deleteAction = vi.fn().mockRejectedValue(new Error('boom'));
    render(
      <DeleteListingDialog listingTitle="My Loft" deleteAction={deleteAction} labels={labels} />,
    );
    fireEvent.click(screen.getByText(labels.trigger));
    fireEvent.change(screen.getByPlaceholderText('My Loft'), { target: { value: 'My Loft' } });
    const confirm = screen.getByText(labels.confirm);
    fireEvent.click(confirm);
    await waitFor(() => {
      expect(screen.getByRole('alert').textContent).toContain(labels.error);
    });
    // The confirm button is no longer stuck on the busy '...' label / disabled.
    expect((screen.getByText(labels.confirm) as HTMLButtonElement).disabled).toBe(false);
  });
});
