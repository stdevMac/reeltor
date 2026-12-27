import { describe, it, expect, vi, beforeEach } from 'vitest';

// Capture the suppression UPDATE without a DB. The route calls
// db.update(users).set({...}).where(...) and awaits it; we record the .set()
// payload and resolve. `users` is a stub table object — the route only passes
// it to drizzle helpers (eq/isNull), which we don't execute here.
const updateSet = vi.fn(
  (_values: Record<string, unknown>) => ({ where: () => Promise.resolve() }),
);
vi.mock('@reeltor/db', () => ({
  db: { update: () => ({ set: updateSet }) },
  getSetting: async () => 'Casa & Co',
  users: {
    id: { name: 'id' },
    marketingOptOutAt: { name: 'marketing_opt_out_at' },
  },
}));

// drizzle-orm's eq/isnull/and/sql are pure builders; we don't need the real
// ones for this test, but importing the real package is harmless. Keep it real
// so `sql\`now()\`` in the route doesn't blow up.

import { POST, GET } from '@/app/api/email/unsubscribe/route';
import { signUnsubscribeToken } from '@reeltor/storage-notify/email-unsubscribe';

const ORIGIN = 'https://example.com';

function getReq(token: string | null): Request {
  const url = token
    ? `${ORIGIN}/api/email/unsubscribe?token=${encodeURIComponent(token)}`
    : `${ORIGIN}/api/email/unsubscribe`;
  return new Request(url, { method: 'GET' });
}

function postReq(token: string | null): Request {
  const url = token
    ? `${ORIGIN}/api/email/unsubscribe?token=${encodeURIComponent(token)}`
    : `${ORIGIN}/api/email/unsubscribe`;
  return new Request(url, { method: 'POST' });
}

// ── POST: the only verb that mutates (RFC 8058 one-click + the human confirm
//    form submit). ─────────────────────────────────────────────────────────
describe('POST /api/email/unsubscribe (RFC 8058 one-click — the ONLY mutating verb)', () => {
  beforeEach(() => updateSet.mockClear());

  it('suppresses marketing email for a valid token and returns a localized HTML 200', async () => {
    const token = signUnsubscribeToken({ userId: 'user-42', locale: 'es-AR' });
    const res = await POST(postReq(token));
    expect(res.status).toBe(200);
    // HTML (not JSON) so the human form submit lands on a friendly page; a 200
    // is all the one-click bot needs.
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    const html = await res.text();
    expect(html).toContain('Te diste de baja'); // es-AR confirmed copy (voseo)
    // The UPDATE was issued and set the opt-out column.
    expect(updateSet).toHaveBeenCalledTimes(1);
    const arg = updateSet.mock.calls[0]![0];
    expect(Object.keys(arg)).toContain('marketingOptOutAt');
  });

  it('renders the pt-BR confirmed page for a pt-BR token', async () => {
    const token = signUnsubscribeToken({ userId: 'user-43', locale: 'pt-BR' });
    const res = await POST(postReq(token));
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Você cancelou a inscrição');
    expect(updateSet).toHaveBeenCalledTimes(1);
  });

  it('rejects a forged/invalid token with 400 and never touches the DB', async () => {
    const res = await POST(postReq('garbage.token'));
    expect(res.status).toBe(400);
    expect(updateSet).not.toHaveBeenCalled();
  });

  it('rejects a missing token with 400', async () => {
    const res = await POST(postReq(null));
    expect(res.status).toBe(400);
    expect(updateSet).not.toHaveBeenCalled();
  });
});

// ── GET: the human-visible footer link. MUST NOT mutate — scanners
//    (SafeLinks/Mimecast/Proofpoint) and prefetchers GET it before any click,
//    so a mutating GET silently opts people out. It renders a confirm FORM
//    whose POST does the actual opt-out. ─────────────────────────────────────
describe('GET /api/email/unsubscribe (human footer link — NON-mutating confirm page)', () => {
  beforeEach(() => updateSet.mockClear());

  it('renders an es-AR confirm form (voseo) and does NOT touch the DB', async () => {
    const token = signUnsubscribeToken({ userId: 'user-7', locale: 'es-AR' });
    const res = await GET(getReq(token));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toMatch(/text\/html/);
    const html = await res.text();
    // A POST form that re-sends the SAME token is what the human clicks.
    expect(html).toMatch(/<form[^>]*method="POST"/i);
    expect(html).toContain('token=');
    // es-AR voseo confirm copy ("Tocá", "Darme de baja"), not the past-tense
    // "Te diste de baja" (which only the POST confirmed page shows).
    expect(html).toContain('Darme de baja');
    expect(html).toContain('Tocá');
    expect(html).not.toContain('Te diste de baja');
    // CRITICAL: a GET (scanner/prefetch) must NOT have run the opt-out UPDATE.
    expect(updateSet).not.toHaveBeenCalled();
  });

  it('renders the pt-BR confirm form for a pt-BR token without mutating', async () => {
    const token = signUnsubscribeToken({ userId: 'user-8', locale: 'pt-BR' });
    const res = await GET(getReq(token));
    const html = await res.text();
    expect(html).toMatch(/<form[^>]*method="POST"/i);
    expect(html).toContain('Cancelar a inscrição');
    expect(updateSet).not.toHaveBeenCalled();
  });

  it('falls back to es-AR confirm copy when the token carries no locale', async () => {
    const token = signUnsubscribeToken({ userId: 'user-9' });
    const res = await GET(getReq(token));
    const html = await res.text();
    expect(html).toContain('Darme de baja');
    expect(updateSet).not.toHaveBeenCalled();
  });

  it('renders an invalid-link page (400) for a bad token and skips the DB', async () => {
    const res = await GET(getReq('totally.invalid'));
    expect(res.status).toBe(400);
    const html = await res.text();
    expect(html).toMatch(/no es válido/i);
    expect(updateSet).not.toHaveBeenCalled();
  });
});

describe('unsubscribe page branding', () => {
  it('uses the instance name in every locale, with no billing wording', async () => {
    for (const locale of ['en', 'es-AR', 'pt-BR'] as const) {
      const token = signUnsubscribeToken({
        userId: '11111111-1111-4111-8111-111111111111',
        locale,
      });
      for (const res of [await GET(getReq(token)), await POST(postReq(token))]) {
        const html = await res.text();
        expect(html).toContain('Casa &amp; Co');
        expect(html).not.toMatch(/Realtor|\{brand\}|billing|facturación|cobrança/);
      }
    }
  });
});
