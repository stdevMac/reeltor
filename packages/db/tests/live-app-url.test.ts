import { afterEach, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { applyLiveAppUrl, db, instanceSettings, liveAppUrl, setSettings } from '../src/index';

const before = process.env.APP_URL;
const clear = () => db.delete(instanceSettings).where(eq(instanceSettings.key, 'APP_URL'));
afterEach(async () => {
  await clear();
  delete process.env.LIVE_APP_URL;
  if (before === undefined) delete process.env.APP_URL;
  else process.env.APP_URL = before;
});

it('follows the address saved in Settings and returns to the original one', async () => {
  process.env.APP_URL = 'https://started-with.example.test';
  await applyLiveAppUrl();
  expect(liveAppUrl()).toBe('https://started-with.example.test');
  await setSettings({ APP_URL: 'https://saved.example.test' });
  await applyLiveAppUrl();
  expect(liveAppUrl()).toBe('https://saved.example.test');
  // The request guard trusts this one, so it must not move.
  expect(process.env.APP_URL).toBe('https://started-with.example.test');
  await setSettings({ APP_URL: null });
  await applyLiveAppUrl();
  expect(liveAppUrl()).toBe('https://started-with.example.test');
});

it('keeps the saved address while the database cannot be read, and catches up later', async () => {
  process.env.APP_URL = 'https://started-with.example.test';
  await setSettings({ APP_URL: 'https://saved.example.test' });
  const select = vi.spyOn(db, 'select').mockImplementation(() => {
    throw new Error('not ready');
  });
  await applyLiveAppUrl();
  expect(liveAppUrl()).toBe('https://started-with.example.test');
  select.mockRestore();
  await applyLiveAppUrl();
  expect(liveAppUrl()).toBe('https://saved.example.test');
});
