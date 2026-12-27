import { describe, it, expect, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import {
  isPrivateIp,
  assertPublicHttpUrl,
  safeImageFetch,
  createValidatingLookup,
  SsrfError,
} from '../src/safe-fetch';

describe('isPrivateIp', () => {
  it.each([
    '::7f00:1', // IPv4-compatible loopback
    '0:0:0:0:0:0:0:1',
    '2002:7f00:1::', // 6to4 loopback
    '2002:a9fe:a9fe::1', // 6to4 metadata address
    'ff02::1',
    'fec0::1',
    '224.0.0.1',
    '255.255.255.255',
    '198.18.0.1',
  ])('refuses %s', (ip) => {
    expect(isPrivateIp(ip)).toBe(true);
  });

  it('flags loopback', () => {
    expect(isPrivateIp('127.0.0.1')).toBe(true);
    expect(isPrivateIp('127.255.255.254')).toBe(true);
    expect(isPrivateIp('::1')).toBe(true);
  });
  it('flags the cloud metadata / link-local range', () => {
    expect(isPrivateIp('169.254.169.254')).toBe(true); // IMDS
    expect(isPrivateIp('169.254.0.1')).toBe(true);
  });
  it('flags RFC1918 private ranges', () => {
    expect(isPrivateIp('10.0.0.1')).toBe(true);
    expect(isPrivateIp('10.255.255.255')).toBe(true);
    expect(isPrivateIp('172.16.0.1')).toBe(true);
    expect(isPrivateIp('172.31.255.255')).toBe(true);
    expect(isPrivateIp('192.168.1.1')).toBe(true);
  });
  it('flags 0.0.0.0 and unspecified IPv6', () => {
    expect(isPrivateIp('0.0.0.0')).toBe(true);
    expect(isPrivateIp('::')).toBe(true);
  });
  it('flags IPv6 ULA (fc00::/7)', () => {
    expect(isPrivateIp('fc00::1')).toBe(true);
    expect(isPrivateIp('fd12:3456::1')).toBe(true);
  });
  it('does NOT flag public addresses', () => {
    expect(isPrivateIp('8.8.8.8')).toBe(false);
    expect(isPrivateIp('1.1.1.1')).toBe(false);
    expect(isPrivateIp('172.32.0.1')).toBe(false); // just outside 172.16/12
    expect(isPrivateIp('11.0.0.1')).toBe(false);
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false); // Cloudflare DNS
  });

  // GAP 1: IPv4-mapped IPv6 must be decoded from EVERY representation, not just
  // the dotted ::ffff:a.b.c.d form. Compressed/hex hextet forms like
  // ::ffff:7f00:1 (= 127.0.0.1) previously slipped through and were classified
  // public, allowing SSRF to loopback/RFC1918/IMDS via an IPv6 literal host.
  it('flags IPv4-mapped IPv6 in dotted form', () => {
    expect(isPrivateIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateIp('::ffff:10.0.0.5')).toBe(true);
    expect(isPrivateIp('::ffff:169.254.169.254')).toBe(true);
  });
  it('flags IPv4-mapped IPv6 in hex/compressed hextet form', () => {
    expect(isPrivateIp('::ffff:7f00:1')).toBe(true); // 127.0.0.1
    expect(isPrivateIp('::ffff:0a00:5')).toBe(true); // 10.0.0.5
    expect(isPrivateIp('::ffff:a9fe:a9fe')).toBe(true); // 169.254.169.254 IMDS
    expect(isPrivateIp('::FFFF:7F00:1')).toBe(true); // case-insensitive
  });
  it('flags NAT64 (64:ff9b::/96) embedding a private IPv4', () => {
    expect(isPrivateIp('64:ff9b::7f00:1')).toBe(true); // 127.0.0.1
    expect(isPrivateIp('64:ff9b::a00:5')).toBe(true); // 10.0.0.5
    expect(isPrivateIp('64:ff9b::a9fe:a9fe')).toBe(true); // IMDS
    expect(isPrivateIp('64:ff9b::169.254.169.254')).toBe(true); // dotted tail
  });
  it('does NOT flag IPv4-mapped/NAT64 of a public IPv4', () => {
    expect(isPrivateIp('::ffff:8.8.8.8')).toBe(false);
    expect(isPrivateIp('::ffff:808:808')).toBe(false); // 8.8.8.8 hex
    expect(isPrivateIp('64:ff9b::808:808')).toBe(false); // NAT64 of 8.8.8.8
  });
  it('does NOT flag a genuine public IPv6 that merely looks similar', () => {
    expect(isPrivateIp('2606:4700:4700::1111')).toBe(false);
    // Not NAT64 (different prefix) and not IPv4-mapped — must stay public.
    expect(isPrivateIp('2001:db8::ffff:7f00:1')).toBe(false);
  });
});

// GAP 1 also affects the URL guard: an IPv6-literal host carrying a mapped
// private IPv4 must be rejected without even resolving DNS.
describe('assertPublicHttpUrl — IPv4-mapped/NAT64 IPv6 literal hosts', () => {
  it('rejects ::ffff:7f00:1 (loopback) literal host', async () => {
    const spy = vi.fn();
    await expect(
      assertPublicHttpUrl('http://[::ffff:7f00:1]/x', spy),
    ).rejects.toBeInstanceOf(SsrfError);
    expect(spy).not.toHaveBeenCalled();
  });
  it('rejects ::ffff:a9fe:a9fe (IMDS) literal host', async () => {
    const spy = vi.fn();
    await expect(
      assertPublicHttpUrl('http://[::ffff:a9fe:a9fe]/latest/meta-data/', spy),
    ).rejects.toBeInstanceOf(SsrfError);
    expect(spy).not.toHaveBeenCalled();
  });
  it('rejects NAT64 64:ff9b::a00:5 (10.0.0.5) literal host', async () => {
    const spy = vi.fn();
    await expect(
      assertPublicHttpUrl('http://[64:ff9b::a00:5]/x', spy),
    ).rejects.toBeInstanceOf(SsrfError);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe('assertPublicHttpUrl', () => {
  const resolveOk = vi.fn(async () => ['93.184.216.34']); // example.com

  it('rejects non-http(s) protocols', async () => {
    await expect(
      assertPublicHttpUrl('file:///etc/passwd', resolveOk),
    ).rejects.toBeInstanceOf(SsrfError);
    await expect(
      assertPublicHttpUrl('ftp://host/x', resolveOk),
    ).rejects.toBeInstanceOf(SsrfError);
    await expect(
      assertPublicHttpUrl('data:text/plain,hi', resolveOk),
    ).rejects.toBeInstanceOf(SsrfError);
  });

  it('rejects a literal private-IP host without resolving', async () => {
    const spy = vi.fn();
    await expect(
      assertPublicHttpUrl('http://169.254.169.254/latest/meta-data/', spy),
    ).rejects.toBeInstanceOf(SsrfError);
    await expect(
      assertPublicHttpUrl('http://127.0.0.1/x', spy),
    ).rejects.toBeInstanceOf(SsrfError);
    await expect(
      assertPublicHttpUrl('http://10.0.0.5/x', spy),
    ).rejects.toBeInstanceOf(SsrfError);
  });

  it('rejects a hostname that RESOLVES to a private IP (rebinding-safe)', async () => {
    const resolvePrivate = vi.fn(async () => ['127.0.0.1']);
    await expect(
      assertPublicHttpUrl('http://internal.evil.test/x', resolvePrivate),
    ).rejects.toBeInstanceOf(SsrfError);
  });

  it('passes a public hostname that resolves to a public IP', async () => {
    await expect(
      assertPublicHttpUrl('https://cdn2.example.com/a.jpg', resolveOk),
    ).resolves.toBeUndefined();
  });

  it('rejects when ANY resolved IP is private', async () => {
    const mixed = vi.fn(async () => ['93.184.216.34', '10.0.0.1']);
    await expect(
      assertPublicHttpUrl('https://cdn.example.com/a.jpg', mixed),
    ).rejects.toBeInstanceOf(SsrfError);
  });
});

describe('safeImageFetch', () => {
  it('rejects an internal-host URL before any fetch is attempted', async () => {
    const fetchSpy = vi.fn();
    await expect(
      safeImageFetch('http://169.254.169.254/x', {
        fetchImpl: fetchSpy as unknown as typeof fetch,
        resolveHost: async () => ['169.254.169.254'],
      }),
    ).rejects.toBeInstanceOf(SsrfError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('rejects a file: URL before any fetch', async () => {
    const fetchSpy = vi.fn();
    await expect(
      safeImageFetch('file:///etc/passwd', {
        fetchImpl: fetchSpy as unknown as typeof fetch,
        resolveHost: async () => [],
      }),
    ).rejects.toBeInstanceOf(SsrfError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('fetches a legit public CDN URL', async () => {
    const body = new Response('imgbytes', {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
    const fetchSpy = vi.fn(async () => body);
    const res = await safeImageFetch('https://cdn.example.com/a.jpg', {
      fetchImpl: fetchSpy as unknown as typeof fetch,
      resolveHost: async () => ['93.184.216.34'],
    });
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledOnce();
  });

  it('re-validates redirect targets and rejects a redirect to a private IP', async () => {
    const redirect = new Response(null, {
      status: 302,
      headers: { location: 'http://169.254.169.254/latest/meta-data/' },
    });
    const fetchSpy = vi.fn(async () => redirect);
    await expect(
      safeImageFetch('https://cdn.example.com/a.jpg', {
        fetchImpl: fetchSpy as unknown as typeof fetch,
        resolveHost: async (host: string) =>
          host === 'cdn.example.com' ? ['93.184.216.34'] : ['169.254.169.254'],
      }),
    ).rejects.toBeInstanceOf(SsrfError);
  });

  it('follows a redirect to another public host', async () => {
    const img = new Response('imgbytes', {
      status: 200,
      headers: { 'content-type': 'image/jpeg' },
    });
    const redirect = new Response(null, {
      status: 301,
      headers: { location: 'https://cdn2.example.com/a.jpg' },
    });
    const fetchSpy = vi
      .fn()
      .mockResolvedValueOnce(redirect)
      .mockResolvedValueOnce(img);
    const res = await safeImageFetch('https://cdn.example.com/a.jpg', {
      fetchImpl: fetchSpy as unknown as typeof fetch,
      resolveHost: async () => ['93.184.216.34'],
    });
    expect(res.status).toBe(200);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('caps the redirect chain', async () => {
    let n = 0;
    const fetchSpy = vi.fn(async () => {
      n += 1;
      return new Response(null, {
        status: 302,
        headers: { location: `https://cdn.example.com/hop${n}.jpg` },
      });
    });
    await expect(
      safeImageFetch('https://cdn.example.com/a.jpg', {
        fetchImpl: fetchSpy as unknown as typeof fetch,
        resolveHost: async () => ['93.184.216.34'],
        maxRedirects: 3,
      }),
    ).rejects.toBeInstanceOf(SsrfError);
  });
});

// GAP 2: connection-time IP pinning. assertPublicHttpUrl resolves DNS once,
// then the runtime resolves the host AGAIN at connect time. A low-TTL attacker
// domain can answer public for validation and private for the connect (DNS
// rebinding within a single hop). The connection's lookup must itself reject
// private/loopback/link-local/metadata results.
describe('createValidatingLookup (connection-time guard)', () => {
  // dns.lookup-compatible signature: (hostname, options, callback)
  type LookupCb = (
    err: NodeJS.ErrnoException | null,
    address: string | { address: string; family: number }[],
    family?: number,
  ) => void;

  function run(
    lookup: ReturnType<typeof createValidatingLookup>,
    host: string,
  ): Promise<{ address: string; family: number }> {
    return new Promise((resolve, reject) => {
      lookup(host, { all: false }, ((err, address, family) => {
        if (err) reject(err);
        else resolve({ address: address as string, family: family as number });
      }) as LookupCb);
    });
  }

  it('passes through and returns a validated public address', async () => {
    const lookup = createValidatingLookup((_host, _opts, cb) => {
      cb(null, '93.184.216.34', 4);
    });
    const { address, family } = await run(lookup, 'cdn.example.com');
    expect(address).toBe('93.184.216.34');
    expect(family).toBe(4);
  });

  it('rejects a connect-time private IP even if validation saw public', async () => {
    // Simulates DNS rebinding: the underlying resolver hands back a private IP
    // at connect time. The validating wrapper must surface an error.
    const lookup = createValidatingLookup((_host, _opts, cb) => {
      cb(null, '127.0.0.1', 4);
    });
    await expect(run(lookup, 'rebind.evil.test')).rejects.toThrow();
  });

  it('rejects a connect-time IMDS / link-local IP', async () => {
    const lookup = createValidatingLookup((_host, _opts, cb) => {
      cb(null, '169.254.169.254', 4);
    });
    await expect(run(lookup, 'rebind.evil.test')).rejects.toThrow();
  });

  it('rejects an IPv4-mapped IPv6 private connect result (GAP1∩GAP2)', async () => {
    const lookup = createValidatingLookup((_host, _opts, cb) => {
      cb(null, '::ffff:7f00:1', 6); // 127.0.0.1
    });
    await expect(run(lookup, 'rebind.evil.test')).rejects.toThrow();
  });

  it('rejects when ANY address in an all:true result is private', async () => {
    const lookup = createValidatingLookup((_host, _opts, cb) => {
      cb(null, [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.1', family: 4 },
      ]);
    });
    await new Promise<void>((resolve, reject) => {
      lookup(
        'rebind.evil.test',
        { all: true },
        ((err) => {
          if (err) resolve();
          else reject(new Error('expected rejection of private address'));
        }) as LookupCb,
      );
    });
  });

  it('propagates an underlying resolver error', async () => {
    const lookup = createValidatingLookup((_host, _opts, cb) => {
      cb(new Error('ENOTFOUND') as NodeJS.ErrnoException, '', 0);
    });
    await expect(run(lookup, 'nope.example.com')).rejects.toThrow(/ENOTFOUND/);
  });
});

describe('safeImageFetch — end-to-end connection pinning', () => {
  it('rejects at FETCH time when the connect lookup yields a private IP, even though URL validation passed', async () => {
    // URL validation passes (resolveHost returns public), but the connection
    // lookup returns loopback — the real undici dispatcher must refuse it.
    await expect(
      safeImageFetch('http://cdn.example.com/a.jpg', {
        resolveHost: async () => ['93.184.216.34'],
        connectionLookup: (_host, _opts, cb) => {
          cb(null, '127.0.0.1', 4); // rebinding: connect points at loopback
        },
      }),
    ).rejects.toBeInstanceOf(SsrfError);
  });

  it('fetches successfully against a loopback server when the connect lookup pins the validated (test) IP', async () => {
    // We spin a real HTTP server on 127.0.0.1, pass URL validation via a stub
    // resolveHost (so the public-IP gate doesn't block our local test host),
    // and have the connection lookup return 127.0.0.1 — but to prove the happy
    // path we bypass the private check by validating against the loopback addr
    // explicitly is impossible, so instead we assert the dispatcher is actually
    // used by checking the request reaches the server. Loopback is private, so
    // a successful fetch must come from a NON-rejecting (public-classified) path.
    // Use the server's real port with a connect lookup that returns 127.0.0.1
    // but mark the test by allowing the address through an override classifier.
    const server: Server = createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      res.end('imgbytes');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = (server.address() as AddressInfo).port;
    try {
      const res = await safeImageFetch(`http://cdn.example.com:${port}/a.jpg`, {
        resolveHost: async () => ['93.184.216.34'],
        // The connect lookup returns the loopback test address; we opt the
        // happy-path test out of the private guard via isAllowedAddress so the
        // real undici connector + dispatcher path is exercised end to end.
        connectionLookup: (_host, _opts, cb) => {
          cb(null, '127.0.0.1', 4);
        },
        isAllowedAddress: (addr) => addr === '127.0.0.1',
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe('imgbytes');
    } finally {
      server.close();
      await once(server, 'close');
    }
  });
});
