import { describe, it, expect, vi, beforeEach } from 'vitest';

const assertNotViewerMock = vi.hoisted(() => vi.fn());
const selectWhere = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi.fn().mockResolvedValue({ id: 'u1' }),
}));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
}));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
// Partial mock: schema.ts (imported by the action for phonesMatch) needs
// ALLOWED_TIMEZONES from @reeltor/listings; only override the profile helpers.
vi.mock('@reeltor/listings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/listings')>();
  return {
    ...actual,
    getAgentProfileByUserId: vi.fn().mockResolvedValue({ market: 'AR' }),
    updatePersonalWhatsappNumber: vi.fn().mockResolvedValue(1),
  };
});
// H7: the action loads the connected business display number to refuse a
// personal number that would collapse escalations to email-only.
vi.mock('@reeltor/db', () => ({
  db: {
    select: () => ({ from: () => ({ where: selectWhere }) }),
  },
  whatsappSessions: { userId: 'user_id', displayPhoneNumber: 'display_phone_number' },
}));
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return { ...actual, eq: vi.fn(actual.eq) };
});
vi.mock('@/lib/funnel-events', () => ({
  recordFunnelEventOnce: vi.fn().mockResolvedValue(undefined),
}));

import { savePersonalWhatsappNumberAction } from './_actions';
import { getAgentProfileByUserId, updatePersonalWhatsappNumber } from '@reeltor/listings';
import { redirect } from 'next/navigation';
import { revalidatePath } from 'next/cache';

function form(value: string): FormData {
  const fd = new FormData();
  fd.set('personalWhatsappE164', value);
  return fd;
}

describe('savePersonalWhatsappNumberAction', () => {
  beforeEach(() => {
    assertNotViewerMock.mockReset();
    assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
    vi.mocked(updatePersonalWhatsappNumber).mockClear().mockResolvedValue(1);
    vi.mocked(getAgentProfileByUserId).mockClear().mockResolvedValue({ market: 'AR' } as never);
    vi.mocked(redirect).mockClear();
    vi.mocked(revalidatePath).mockClear();
    // No connected business number by default — distinctness check is a no-op.
    selectWhere.mockReset().mockResolvedValue([]);
  });

  it('bounces a read-only viewer to numberError=viewer_read_only without writing', async () => {
    // The guard redirects then rethrows; in prod redirect() throws NEXT_REDIRECT
    // and halts first. redirect is a no-op mock here, so the rethrow surfaces —
    // either way no write runs. Assert on the bounce target (load-bearing).
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    await expect(
      savePersonalWhatsappNumberAction('en', form('+5491133334444')),
    ).rejects.toThrow('viewer role is read-only');
    expect(updatePersonalWhatsappNumber).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith(
      '/en/app/whatsapp?numberError=viewer_read_only',
    );
  });

  it('saves a valid E.164 number and redirects with numberSaved=1', async () => {
    await savePersonalWhatsappNumberAction('en', form('+5491133334444'));
    expect(updatePersonalWhatsappNumber).toHaveBeenCalledWith('u1', '+5491133334444');
    expect(revalidatePath).toHaveBeenCalledWith('/en/app/whatsapp');
    expect(redirect).toHaveBeenCalledWith('/en/app/whatsapp?numberSaved=1');
  });

  it('trims surrounding whitespace before saving', async () => {
    await savePersonalWhatsappNumberAction('en', form('  +5491133334444  '));
    expect(updatePersonalWhatsappNumber).toHaveBeenCalledWith('u1', '+5491133334444');
  });

  it('normalizes a local market number before saving', async () => {
    await savePersonalWhatsappNumberAction('es-AR', form('11-3333-4444'));
    expect(updatePersonalWhatsappNumber).toHaveBeenCalledWith('u1', '+5491133334444');
    expect(revalidatePath).toHaveBeenCalledWith('/es-AR/app/whatsapp');
    expect(redirect).toHaveBeenCalledWith('/es-AR/app/whatsapp?numberSaved=1');
  });

  it('rejects an unnormalizable number without writing, redirecting with numberError', async () => {
    await savePersonalWhatsappNumberAction('es-AR', form('not-a-phone'));
    expect(updatePersonalWhatsappNumber).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('/es-AR/app/whatsapp?numberError=invalid_phone');
  });

  it('rejects an empty number', async () => {
    await savePersonalWhatsappNumberAction('en', form(''));
    expect(updatePersonalWhatsappNumber).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('/en/app/whatsapp?numberError=invalid_phone');
  });

  it('preserves the locale in the redirect path', async () => {
    await savePersonalWhatsappNumberAction('pt-BR', form('+5511999998888'));
    expect(redirect).toHaveBeenCalledWith('/pt-BR/app/whatsapp?numberSaved=1');
  });

  it('redirects with numberError when no profile row was updated', async () => {
    vi.mocked(updatePersonalWhatsappNumber).mockResolvedValue(0);
    await savePersonalWhatsappNumberAction('en', form('+5491133334444'));
    expect(redirect).toHaveBeenCalledWith('/en/app/whatsapp?numberError=generic');
    expect(revalidatePath).not.toHaveBeenCalled();
  });

  // H7: personal == business collapses every escalation to email-only
  // (pickEscalationTarget sameNumberMode=true). Refuse the save so the agent
  // cannot silently degrade the headline handoff channel.
  it('rejects a personal number equal to the connected business number (H7)', async () => {
    selectWhere.mockResolvedValueOnce([
      { displayPhoneNumber: '+5491133334444', workJid: '5491133334444@s.whatsapp.net' },
    ]);
    await savePersonalWhatsappNumberAction('en', form('+5491133334444'));
    expect(updatePersonalWhatsappNumber).not.toHaveBeenCalled();
    expect(revalidatePath).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('/en/app/whatsapp?numberError=same_number');
  });

  it('rejects when personal matches business digits ignoring formatting (H7)', async () => {
    selectWhere.mockResolvedValueOnce([
      { displayPhoneNumber: '+54 9 11 3333-4444', workJid: null },
    ]);
    await savePersonalWhatsappNumberAction('en', form('+5491133334444'));
    expect(updatePersonalWhatsappNumber).not.toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith('/en/app/whatsapp?numberError=same_number');
  });

  it('allows a personal number that differs from the connected business number', async () => {
    selectWhere.mockResolvedValueOnce([
      { displayPhoneNumber: '+5491100000000', workJid: '5491100000000@s.whatsapp.net' },
    ]);
    await savePersonalWhatsappNumberAction('en', form('+5491133334444'));
    expect(updatePersonalWhatsappNumber).toHaveBeenCalledWith('u1', '+5491133334444');
    expect(redirect).toHaveBeenCalledWith('/en/app/whatsapp?numberSaved=1');
  });
});
