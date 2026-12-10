import { describe, it, expect, vi } from 'vitest';

const redirectSpy = vi.hoisted(() => vi.fn((url: string) => { throw new Error(`REDIRECT:${url}`); }));
vi.mock('next/navigation', () => ({ permanentRedirect: redirectSpy }));

import TryPage from '@/app/[locale]/try/page';

describe('/[locale]/try (Task 3)', () => {
  it('permanently redirects to /[locale]/demo', async () => {
    await expect(
      TryPage({ params: Promise.resolve({ locale: 'es-AR' }) }),
    ).rejects.toThrow('REDIRECT:/es-AR/demo');
    expect(redirectSpy).toHaveBeenCalledWith('/es-AR/demo');
  });
});
