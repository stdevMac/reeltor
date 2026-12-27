import { describe, it, expect } from 'vitest';
import { isProtectedPath } from '@/lib/protected-paths';

// The anonymous public booking flow (/p/[slug]/book) calls these endpoints
// without a session. They MUST be public, or the auth gate 307-redirects the
// fetch to /sign-in and the booking silently fails.
describe('isProtectedPath — public booking endpoints', () => {
  it('leaves the anonymous booking POST public', () => {
    expect(isProtectedPath('/api/listings/abc123/viewings')).toBe(false);
    expect(isProtectedPath('/es-AR/api/listings/abc123/viewings')).toBe(false);
  });

  it('leaves the open-slots GET public', () => {
    expect(isProtectedPath('/api/listings/abc123/slots')).toBe(false);
    expect(isProtectedPath('/api/listings/abc123/viewing-request')).toBe(false);
    expect(isProtectedPath('/pt-BR/api/listings/abc123/slots')).toBe(false);
  });

  it('keeps the existing track beacon public', () => {
    expect(isProtectedPath('/api/listings/abc123/track')).toBe(false);
  });

  it('still protects other /api/listings/:id endpoints', () => {
    expect(isProtectedPath('/api/listings/abc123/first-touch')).toBe(true);
    expect(isProtectedPath('/api/listings/abc123/video')).toBe(true);
    expect(isProtectedPath('/api/listings/abc123/photos')).toBe(true);
    expect(isProtectedPath('/api/listings/abc123')).toBe(true);
  });

  it('does not let a deeper path masquerade as a public endpoint', () => {
    // /viewings is public, but /viewings/<something> must not be.
    expect(isProtectedPath('/api/listings/abc123/viewings/evil')).toBe(true);
    expect(isProtectedPath('/api/listings/abc123/slots/evil')).toBe(true);
  });

  it('still protects the app + other API prefixes', () => {
    expect(isProtectedPath('/app')).toBe(true);
    expect(isProtectedPath('/api/session-status')).toBe(false);
    expect(isProtectedPath('/api/me/export/leads.csv')).toBe(true);
    expect(isProtectedPath('/api/videos')).toBe(true);
  });

  // SEC-03: default-deny authenticated surfaces that previously relied on
  // handler-only ensureUser/adminGuard.
  it('protects admin, geo, search, viewings, ops-assistant, marketing APIs', () => {
    expect(isProtectedPath('/api/admin/users/x/credits')).toBe(true);
    expect(isProtectedPath('/api/geo/geocode')).toBe(true);
    expect(isProtectedPath('/api/search')).toBe(true);
    expect(isProtectedPath('/api/viewings/abc')).toBe(true);
    expect(isProtectedPath('/api/ops-assistant/chat')).toBe(true);
    expect(isProtectedPath('/api/marketing/packages')).toBe(true);
  });

  it('exempts Meta Cloud and Evolution WhatsApp webhooks while keeping control endpoints protected', () => {
    expect(isProtectedPath('/api/whatsapp/webhook')).toBe(false);
    expect(isProtectedPath('/api/whatsapp/evolution/webhook')).toBe(false);
    expect(isProtectedPath('/api/whatsapp/status')).toBe(true);
    expect(isProtectedPath('/api/whatsapp/connect')).toBe(true);
    expect(isProtectedPath('/api/whatsapp/disconnect')).toBe(true);
  });
});
