import { describe, it, expect, vi, beforeEach } from 'vitest';

const sends: Array<{ html?: string; subject?: string }> = [];

vi.mock('resend', () => {
  class Resend {
    emails = {
      send: async (payload: { html?: string; subject?: string }) => {
        sends.push(payload);
        return { data: { id: 'test' }, error: null };
      },
    };
  }
  return { Resend };
});

describe('notify audit fixes (PUB-01, PUB-03)', () => {
  beforeEach(async () => {
    sends.length = 0;
    process.env.RESEND_API_KEY = 're_test';
    process.env.RESEND_FROM = 'test@example.com';
    process.env.APP_URL = 'https://example.com';
    vi.resetModules();
  });

  it('welcome email carries no leftover SaaS money-back or plan copy', async () => {
    const { notifyWelcome, __notifyResetForTests } = await import(
      '../src/notify'
    );
    __notifyResetForTests?.();
    for (const locale of ['en', 'es-AR', 'pt-BR']) {
      await notifyWelcome({ to: 'agent@example.com', locale });
    }
    expect(sends.length).toBe(3);
    for (const { html } of sends) {
      expect(html).not.toMatch(/money.?back|guarantee|garant|14.day|reembolso|reintegro/i);
      expect(html).toMatch(/whatsapp/i);
    }
  });

  it('first-lead email HTML-escapes buyer name', async () => {
    const { notifyFirstLead, __notifyResetForTests } = await import(
      '../src/notify'
    );
    __notifyResetForTests?.();
    await notifyFirstLead({
      to: 'agent@example.com',
      buyerName: '<script>alert(1)</script>',
      locale: 'en',
    });
    expect(sends.length).toBe(1);
    const html = sends[0]?.html ?? '';
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});
