import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const smtpSent: Array<Record<string, unknown>> = [];
const resendSent: Array<{ payload: Record<string, unknown>; opts?: unknown }> = [];
const resendMode = vi.hoisted(() => ({ fail: false }));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: vi.fn(() => ({
      sendMail: vi.fn(async (mail: Record<string, unknown>) => {
        smtpSent.push(mail);
        return { messageId: 'smtp-msg-1' };
      }),
    })),
  },
}));

vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(function () {
    return {
    emails: {
      send: vi.fn(async (payload: Record<string, unknown>, opts?: unknown) => {
        if (resendMode.fail) {
          return {
            data: null,
            error: { name: 'rate_limit_exceeded', message: 'Slow down' },
          };
        }
        resendSent.push({ payload, opts });
        return { data: { id: 're-msg-1' }, error: null };
      }),
    },
  };
  }),
}));

import {
  __emailResetForTests,
  createLogEmailTransport,
  createSmtpEmailTransport,
  EmailSendError,
  resolveEmailProvider,
  sendEmail,
} from '../src/email';
import {
  sendAuthMagicLinkEmail,
  sendOpsAlertEmail,
  sendSupportEmail,
  sendViewingRequestEmail,
} from '../src/notify';

describe('unified EmailTransport (log | smtp | resend)', () => {
  const keys = [
    'EMAIL_PROVIDER',
    'EMAIL_FROM',
    'SMTP_HOST',
    'SMTP_PORT',
    'SMTP_USER',
    'SMTP_PASS',
    'SMTP_SECURE',
    'RESEND_API_KEY',
    'RESEND_FROM',
  ] as const;
  const saved: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const k of keys) {
      saved[k] = process.env[k];
      delete process.env[k];
    }
    smtpSent.length = 0;
    resendSent.length = 0;
    resendMode.fail = false;
    __emailResetForTests();
  });

  afterEach(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    __emailResetForTests();
  });

  it('defaults to zero-account log transport and emits structured JSON with magic-link URL & attachments', async () => {
    expect(resolveEmailProvider()).toBe('log');
    const lines: string[] = [];
    const transport = createLogEmailTransport((line) => lines.push(line));
    const res = await transport.send({
      to: 'agent@example.com',
      subject: 'Your sign-in link',
      text: 'Click: https://my.reeltor.local/api/auth/callback/email?token=abc',
      attachments: [
        {
          filename: 'viewing.ics',
          content: 'BEGIN:VCALENDAR\r\nEND:VCALENDAR',
          contentType: 'text/calendar; method=REQUEST',
        },
      ],
    });
    expect(res.sent).toBe(true);
    expect(res.provider).toBe('log');
    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0]!) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      event: 'email.log',
      to: ['agent@example.com'],
      subject: 'Your sign-in link',
      magicLinkUrl:
        'https://my.reeltor.local/api/auth/callback/email?token=abc',
      attachments: [
        {
          filename: 'viewing.ics',
          contentType: 'text/calendar; method=REQUEST',
        },
      ],
    });
  });

  it.each([
    ['https://my.test/es-AR/reset-password?token=a%2Fb'],
    ['https://my.test/en/app/team/join?token=abc-123'],
  ])('log transport surfaces %s without the htmlToText parenthesis', async (url) => {
    const lines: string[] = [];
    await createLogEmailTransport((line) => lines.push(line)).send({
      to: 'agent@example.com',
      subject: 'Action needed',
      text: `Open (${url})`,
      html: `<a href="${url}">Open</a>`,
    });
    expect((JSON.parse(lines[0]!) as { magicLinkUrl?: string }).magicLinkUrl).toBe(url);
  });

  it.each([
    ['465', 'false', true],
    ['587', 'false', false],
    ['587', 'true', true],
  ])('SMTP port %s with SMTP_SECURE=%s uses implicit TLS: %s', async (port, flag, secure) => {
    const { default: nodemailer } = await import('nodemailer');
    vi.mocked(nodemailer.createTransport).mockClear();
    await createSmtpEmailTransport({
      SMTP_HOST: 'smtp.test',
      SMTP_PORT: port,
      SMTP_SECURE: flag,
    }).send({ to: 'a@example.com', subject: 's', text: 't' });
    expect(nodemailer.createTransport).toHaveBeenCalledWith(
      expect.objectContaining({ secure }),
    );
  });

  it('delivers via SMTP (nodemailer) including replyTo, headers, and .ics calendar attachment', async () => {
    process.env.EMAIL_PROVIDER = 'smtp';
    process.env.SMTP_HOST = 'localhost';
    process.env.SMTP_PORT = '1025';
    process.env.EMAIL_FROM = 'Brokerage <hello@brokerage.test>';

    expect(resolveEmailProvider()).toBe('smtp');
    const res = await sendViewingRequestEmail({
      to: 'agent@brokerage.test',
      agentDisplayName: 'Lucia',
      agentLocale: 'es-AR',
      buyerName: 'Mateo',
      whenText: 'Lun 8 Jun, 17:00',
      listingLabel: 'Palermo Soho 2 amb',
      inboxHref: 'https://brokerage.test/es-AR/app/inbox',
      icsContent: 'BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nEND:VCALENDAR',
      icsMethod: 'REQUEST',
    });

    expect(res).toEqual({
      sent: true,
      provider: 'smtp',
      messageId: 'smtp-msg-1',
    });
    expect(smtpSent).toHaveLength(1);
    const mail = smtpSent[0]!;
    expect(mail.from).toBe('Brokerage <hello@brokerage.test>');
    expect(mail.to).toEqual(['agent@brokerage.test']);
    expect(String(mail.subject)).toContain('Palermo Soho 2 amb');
    const attachments = mail.attachments as Array<{
      filename: string;
      contentType: string;
      content: Buffer;
    }>;
    expect(attachments).toHaveLength(1);
    expect(attachments[0]!.filename).toBe('viewing.ics');
    expect(attachments[0]!.contentType).toBe('text/calendar; method=REQUEST');
    expect(attachments[0]!.content.toString('utf8')).toContain('BEGIN:VCALENDAR');
  });

  it('delivers via Resend with idempotencyKey and throws EmailSendError on API error', async () => {
    process.env.EMAIL_PROVIDER = 'resend';
    process.env.RESEND_API_KEY = 're_test_123';
    process.env.EMAIL_FROM = 'Ops <ops@brokerage.test>';

    const res = await sendOpsAlertEmail({
      to: ['admin@brokerage.test'],
      rule: 'queue_wedged',
      severity: 'critical',
      subject: 'media',
      detail: 'Queue depth > 50',
      idempotencyKey: 'ops-1',
    });
    expect(res).toEqual({
      sent: true,
      provider: 'resend',
      messageId: 're-msg-1',
    });
    expect(resendSent).toHaveLength(1);
    expect(resendSent[0]!.opts).toEqual({ idempotencyKey: 'ops-1' });
    expect(resendSent[0]!.payload.subject).toBe(
      '[Realtor CRITICAL] queue_wedged: media',
    );

    resendMode.fail = true;
    await expect(
      sendEmail({ to: 'a@b.test', subject: 'hi', text: 'body' }),
    ).rejects.toBeInstanceOf(EmailSendError);
  });

  it('returns { sent: false, skipped: "no_client" } when EMAIL_PROVIDER=resend has no key', async () => {
    process.env.EMAIL_PROVIDER = 'resend';
    const res = await sendEmail({ to: 'a@b.test', subject: 'hi', text: 'body' });
    expect(res).toEqual({
      sent: false,
      provider: 'resend',
      skipped: 'no_client',
    });
  });

  it('exports sendAuthMagicLinkEmail and sendSupportEmail working on default log transport', async () => {
    const spy = vi.spyOn(console, 'info').mockImplementation(() => {});
    try {
      const authRes = await sendAuthMagicLinkEmail({
        to: 'new@example.com',
        url: 'https://brokerage.test/api/auth/callback/email?token=xyz',
        locale: 'en',
      });
      expect(authRes.sent).toBe(true);
      expect(authRes.provider).toBe('log');

      const supportRes = await sendSupportEmail({
        to: ['ops@brokerage.test'],
        issue: 'Cannot import listing',
        escalationId: 'esc-1',
        userEmail: 'agent@example.com',
      });
      expect(supportRes.sent).toBe(true);
      expect(supportRes.provider).toBe('log');
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });
});
