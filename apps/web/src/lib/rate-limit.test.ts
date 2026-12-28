import { describe, it, expect } from 'vitest';
import { clientIpFromHeaders, isFailClosedRateLimitKey, rateLimitAddress } from './rate-limit';

function h(init: Record<string, string>): Headers {
  return new Headers(init);
}

describe('clientIpFromHeaders', () => {
  it('prefers X-Real-IP (set by our nginx to $remote_addr)', () => {
    expect(clientIpFromHeaders(h({ 'x-real-ip': '203.0.113.7' }))).toBe(
      '203.0.113.7',
    );
  });

  it('IGNORES a spoofed leftmost X-Forwarded-For when X-Real-IP is present', () => {
    // The prod nginx APPENDS to XFF (X-Forwarded-For $proxy_add_x_forwarded_for),
    // so the LEFTMOST entry is whatever the client sent — attacker-controlled.
    // X-Real-IP is the trustworthy source and must win.
    const ip = clientIpFromHeaders(
      h({
        'x-real-ip': '203.0.113.7',
        'x-forwarded-for': '1.1.1.1, 203.0.113.7',
      }),
    );
    expect(ip).toBe('203.0.113.7');
    expect(ip).not.toBe('1.1.1.1');
  });

  it('falls back to the RIGHTMOST X-Forwarded-For entry when only XFF is set', () => {
    // The rightmost entry is the one closest to our proxy — the least
    // client-controllable. A spoofed leftmost entry must not change the key.
    expect(
      clientIpFromHeaders(h({ 'x-forwarded-for': '1.1.1.1, 9.9.9.9' })),
    ).toBe('9.9.9.9');
  });

  it('a spoofed leftmost XFF does not change the derived IP (rightmost wins)', () => {
    const a = clientIpFromHeaders(h({ 'x-forwarded-for': '9.9.9.9' }));
    const b = clientIpFromHeaders(
      h({ 'x-forwarded-for': '6.6.6.6, 9.9.9.9' }),
    );
    expect(a).toBe('9.9.9.9');
    expect(b).toBe('9.9.9.9');
    expect(a).toBe(b);
  });

  it('trims whitespace around the chosen XFF entry', () => {
    expect(
      clientIpFromHeaders(h({ 'x-forwarded-for': '1.1.1.1 ,  9.9.9.9  ' })),
    ).toBe('9.9.9.9');
  });

  it('returns "unknown" when no IP headers are present (dev)', () => {
    expect(clientIpFromHeaders(h({}))).toBe('unknown');
  });

  it('ignores an empty X-Real-IP and falls through to XFF', () => {
    expect(
      clientIpFromHeaders(h({ 'x-real-ip': '   ', 'x-forwarded-for': '9.9.9.9' })),
    ).toBe('9.9.9.9');
  });

  it('uses CF-Connecting-IP when X-Real-IP is absent', () => {
    expect(
      clientIpFromHeaders(h({ 'cf-connecting-ip': '198.51.100.9' })),
    ).toBe('198.51.100.9');
  });

  it('prefers edge-owned X-Real-IP over CF-Connecting-IP (anti-spoof)', () => {
    expect(
      clientIpFromHeaders(
        h({
          'x-real-ip': '203.0.113.7',
          'cf-connecting-ip': '1.1.1.1',
          'x-forwarded-for': '8.8.8.8, 203.0.113.7',
        }),
      ),
    ).toBe('203.0.113.7');
  });

  it('prefers CF-Connecting-IP over spoofable leftmost XFF', () => {
    expect(
      clientIpFromHeaders(
        h({
          'cf-connecting-ip': '198.51.100.9',
          'x-forwarded-for': '1.1.1.1, 9.9.9.9',
        }),
      ),
    ).toBe('198.51.100.9');
  });
});

describe('isFailClosedRateLimitKey', () => {
  it('fails closed for agent-credit and calendar keys', () => {
    expect(isFailClosedRateLimitKey('listing-chat:1.2.3.4')).toBe(true);
    expect(isFailClosedRateLimitKey('listing-chat-contact:1.2.3.4')).toBe(true);
    expect(isFailClosedRateLimitKey('viewing-book:listing-1')).toBe(true);
  });

  it('fails closed for public concierge COGS keys', () => {
    expect(isFailClosedRateLimitKey('concierge:1.2.3.4')).toBe(true);
    expect(isFailClosedRateLimitKey('concierge-mint:1.2.3.4')).toBe(true);
  });

  it('fails closed for authenticated paid-AI / video COGS keys', () => {
    expect(isFailClosedRateLimitKey('touchup:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('voice-process:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('classify:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('ops-assistant:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('listing-video:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('listing-video-preview:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('videos-post:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('first-touch:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('wa-send:u1')).toBe(true);
    expect(isFailClosedRateLimitKey('video-events:1.2.3.4:slug')).toBe(true);
  });

  it('fails closed for public proof/grader COGS keys', () => {
    expect(isFailClosedRateLimitKey('proof-session:1.2.3.4')).toBe(true);
    expect(isFailClosedRateLimitKey('proof-chat:session-1')).toBe(true);
    expect(isFailClosedRateLimitKey('grader:1.2.3.4')).toBe(true);
  });

  it('fails open for non-COGS surfaces', () => {
    expect(isFailClosedRateLimitKey('funnel:1.2.3.4')).toBe(false);
    expect(isFailClosedRateLimitKey('me-export:u1')).toBe(false);
    expect(isFailClosedRateLimitKey('wa-connect:u1')).toBe(false);
    expect(isFailClosedRateLimitKey('search:u1')).toBe(false);
    expect(isFailClosedRateLimitKey('geocode:u1')).toBe(false);
  });
});

describe('rateLimitAddress', () => {
  it.each([
    ['203.0.113.7', '203.0.113.7'],
    ['::ffff:203.0.113.7', '203.0.113.7'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:0DB8:1:2::9', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%en0', 'fe80:0:0:0::/64'],
    ['unknown', 'unknown'],
  ])('counts %s as %s', (ip, key) => {
    expect(rateLimitAddress(ip)).toBe(key);
  });
});
