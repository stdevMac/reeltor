// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

import { ConnectButton } from '../src/app/[locale]/app/whatsapp/_components/connect-button';
import { EvolutionQrPanel } from '../src/app/[locale]/app/whatsapp/_components/evolution-qr-panel';

let server: EventTarget;
class FakeEventSource extends EventTarget {
  constructor() {
    super();
    server = this;
  }
  close() {}
}
const says = (event: string, data: object = {}) =>
  act(async () => {
    server.dispatchEvent(new MessageEvent(event, { data: JSON.stringify(data) }));
  });
const QR = { qr: 'data:image/png;base64,AAAA' };
const code = () => screen.queryByAltText('evolution.qrAlt');
const waiting = () => screen.queryByText('evolution.statusWaiting');

beforeEach(() => {
  router.refresh.mockReset();
  vi.stubGlobal('EventSource', FakeEventSource);
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('shows a code again when a linked phone turns out to be unlinked', async () => {
  render(<EvolutionQrPanel locale="es-AR" initialPaired />);
  await says('status', { paired: true });
  expect(code()).toBeNull();
  expect(waiting()).toBeNull();
  await says('qr', QR);
  expect(code()).not.toBeNull();
  await says('connected');
  expect(code()).toBeNull();
  expect(waiting()).toBeNull();
  await says('disconnected');
  expect(waiting()).not.toBeNull();
  expect(router.refresh).toHaveBeenCalledTimes(2);
});

it('notices a phone that was scanned while the page was loading', async () => {
  render(<EvolutionQrPanel locale="es-AR" initialPaired={false} />);
  expect(waiting()).not.toBeNull();
  await says('status', { paired: true });
  expect(waiting()).toBeNull();
  expect(router.refresh).toHaveBeenCalledTimes(1);
});

it.each([
  ['evolution', false],
  ['meta-cloud', true],
])('after Connect with %s it says "connected": %s', async (mode, connected) => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ ok: true, mode })));
  render(
    <ConnectButton
      locale="es-AR"
      label="Connect"
      redirectingLabel="…"
      connectedLabel="Connected"
      errorLabel="error"
      configLabel="config"
      rateLimitedLabel="limit"
      numberInUseLabel="in use"
      contactHref="#"
      contactSupportLabel="contact"
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole('button'));
  });
  await vi.waitFor(() => expect(router.refresh).toHaveBeenCalled());
  expect(screen.queryByText('Connected') !== null).toBe(connected);
});
