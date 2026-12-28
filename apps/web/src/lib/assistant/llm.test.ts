import { afterEach, expect, it, vi } from 'vitest';

const configured = vi.hoisted(() => vi.fn());
vi.mock('@reeltor/conversation', () => ({ isLlmConfiguredAsync: configured }));

import { getAssistantLlm } from './llm';

afterEach(() => configured.mockReset());

it('offers no model when none is configured, so built-in answers are used', async () => {
  configured.mockResolvedValue(false);
  await expect(getAssistantLlm()).resolves.toEqual({ primary: null });
  configured.mockResolvedValue(true);
  expect((await getAssistantLlm()).primary).not.toBeNull();
});
