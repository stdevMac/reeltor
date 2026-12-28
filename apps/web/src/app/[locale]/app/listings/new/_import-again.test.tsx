// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, it, vi } from 'vitest';
import messages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import { ImportFromFlyer } from './_import-flyer';
import { ImportFromText } from './_import-text';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

afterEach(() => {
  vi.unstubAllGlobals();
  document.body.innerHTML = '';
});

async function mount(node: React.ReactNode) {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ id: 'imp-1' })));
  const box = document.body.appendChild(document.createElement('div'));
  await act(async () => createRoot(box).render(node));
  return box;
}

it('takes another pasted text once the first one filled the form', async () => {
  const box = await mount(
    <NextIntlClientProvider locale="en" messages={messages}>
      <ImportFromText locale="en" />
    </NextIntlClientProvider>,
  );
  const area = box.querySelector('textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      area,
      'House for sale, 3 beds',
    );
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => box.querySelector('form')!.requestSubmit());
  expect(router.replace).toHaveBeenCalledWith(expect.stringContaining('importId=imp-1'));
  expect(area.disabled).toBe(false);
  expect(box.querySelector('button')!.disabled).toBe(false);
});

it('takes another flyer once the first one filled the form', async () => {
  const labels = { title: 't', description: 'd', submit: 'Upload', submitting: 'Reading', errors: {} };
  const box = await mount(<ImportFromFlyer locale="en" labels={labels as never} />);
  const input = box.querySelector('input')!;
  Object.defineProperty(input, 'files', { value: [new File(['x'], 'a.jpg')] });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await new Promise((resolve) => setTimeout(resolve, 10));
  });
  expect(router.replace).toHaveBeenCalledWith(expect.stringContaining('importId=imp-1'));
  expect(box.querySelector('button')!.textContent).toBe('Upload');
});
