// @vitest-environment jsdom
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

// The React that Next ships to the browser, not the one in node_modules/react.
const require = createRequire(import.meta.url);
const next = path.dirname(require.resolve('next/package.json'));
const React = require(path.join(next, 'dist/compiled/react')) as typeof import('react');
const { hydrateRoot } = require(
  path.join(next, 'dist/compiled/react-dom/client'),
) as typeof import('react-dom/client');

/** Content of a streamed page that arrives just after React starts reading it. */
function late(node: React.ReactNode) {
  return {
    $$typeof: Symbol.for('react.lazy'),
    _payload: Promise.resolve(node),
    _init: (promise: Promise<unknown> & { status?: string; value?: unknown }) => {
      if (promise.status === 'fulfilled') return promise.value;
      if (!promise.status) {
        promise.status = 'pending';
        void promise.then((value) => {
          promise.status = 'fulfilled';
          promise.value = value;
        });
      }
      throw promise;
    },
  } as unknown as React.ReactNode;
}

afterEach(() => {
  document.body.innerHTML = '';
});

// Without patches/ the page is thrown away and built again, now and then, when
// the connection is slow.
describe('a page whose content arrives in parts', () => {
  it.each([0, 1, 2])('keeps the server page when the late part follows %i elements', async (before) => {
    const siblings = Array.from({ length: before }, (_, i) => `<i>${i}</i>`).join('');
    document.body.innerHTML = `<div id="root"><main>${siblings}<p>late</p></main></div>`;
    const root = document.getElementById('root')!;
    const main = root.firstChild;
    const paragraph = root.querySelector('p');
    const onRecoverableError = vi.fn();

    const { createElement: h } = React;
    let app: ReturnType<typeof hydrateRoot> | undefined;
    const page = h(
      'main',
      null,
      ...Array.from({ length: before }, (_, i) => h('i', { key: i }, String(i))),
      late(h('p', { key: 'late' }, 'late')),
    );
    // As Next starts a page.
    React.startTransition(() => {
      app = hydrateRoot(root, page, { onRecoverableError });
    });
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(onRecoverableError).not.toHaveBeenCalled();
    expect(root.firstChild).toBe(main);
    expect(root.querySelector('p')).toBe(paragraph);
    app?.unmount();
  });
});
