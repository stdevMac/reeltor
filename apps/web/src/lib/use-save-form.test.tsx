// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSaveForm, type SaveAction } from './use-save-form';

afterEach(cleanup);

function Form({ save }: { save: SaveAction }) {
  const { refusal, formProps } = useSaveForm(save);
  return (
    <form {...formProps}>
      <input name="title" aria-label="title" defaultValue="" />
      <button type="submit">Save</button>
      {refusal && <p role="alert">{refusal.error}</p>}
    </form>
  );
}

it('keeps what was typed when the connection drops', async () => {
  const save = vi.fn<SaveAction>().mockRejectedValue(new TypeError('Failed to fetch'));
  render(<Form save={save} />);
  const title = screen.getByLabelText<HTMLInputElement>('title');
  fireEvent.change(title, { target: { value: 'Casa en Palermo' } });
  fireEvent.click(screen.getByText('Save'));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('generic'));
  expect(screen.getByLabelText('title')).toBe(title);
  await waitFor(() => expect(title.form?.dataset.dirty).toBe('true'));
});
