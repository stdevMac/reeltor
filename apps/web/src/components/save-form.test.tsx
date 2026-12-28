// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import type { Refusal } from '@/lib/use-save-form';
import { SaveForm } from './save-form';

vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);

// Browsers ask first and reset after; happy-dom resets before it asks.
const reset = HTMLFormElement.prototype.reset;
HTMLFormElement.prototype.reset = function () {
  if (this.dispatchEvent(new Event('reset', { bubbles: true, cancelable: true }))) reset.call(this);
};

it('keeps what was typed when the save is refused, and says why each time', async () => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const action = vi.fn(async (_: FormData): Promise<Refusal | void> => ({ error: 'invalid_phone' }));
  await act(async () =>
    root.render(
      <SaveForm action={action} messages={{ invalid_phone: 'Wrong phone', generic: 'Not saved' }}>
        <input name="phone" defaultValue="old" />
        <button>Save</button>
      </SaveForm>,
    ),
  );
  const input = host.querySelector('input')!;
  const form = host.querySelector('form')!;
  const save = () => act(async () => form.requestSubmit(host.querySelector('button')!));

  for (const typed of ['1', '2']) {
    input.value = typed;
    await save();
    expect(input.value).toBe(typed);
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Wrong phone');
    expect(form.dataset.dirty).toBe('true');
  }
  expect(action.mock.lastCall![0].get('phone')).toBe('2');

  action.mockResolvedValueOnce({ error: 'something new' });
  await save();
  expect(host.querySelector('[role=alert]')?.textContent).toBe('Not saved');

  action.mockResolvedValueOnce(undefined);
  await save();
  expect(host.querySelector('[role=alert]')).toBeNull();
  expect(form.dataset.dirty).toBeUndefined();
  await act(async () => root.unmount());
});
