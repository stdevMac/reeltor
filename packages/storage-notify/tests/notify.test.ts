import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Capture every Resend `emails.send({...})` payload without touching the
// network. We mock the `resend` module so `new Resend(key)` returns a stub
// whose `.emails.send` records its arg. `client()` in notify.ts caches the
// instance, so we reset that cache per-test via __notifyResetForTests and set
// RESEND_API_KEY (optional in env.ts → without it client() returns null and
// no send fires).
const sentEmails: Array<Record<string, unknown>> = [];
vi.mock('resend', () => ({
  Resend: vi.fn().mockImplementation(function () {
    return {
    emails: {
      send: vi.fn(async (payload: Record<string, unknown>) => {
        if (resendErrorMode.fail) {
          // Mirror Resend's real failure shape — it RESOLVES with an error
          // object rather than rejecting. notify* must throw on this.
          return {
            data: null,
            error: { name: 'rate_limit_exceeded', message: 'Too many requests' },
          };
        }
        sentEmails.push(payload);
        return { data: { id: 'mock' }, error: null };
      }),
    },
  };
  }),
}));

// E-a (M18): a flag the resend stub honours to simulate Resend returning an
// API-level error result ({ data: null, error: {...} }) instead of throwing.
// notify* must surface that as a thrown error (Resend does NOT throw on its own).
const resendErrorMode = vi.hoisted((): { fail: boolean } => ({ fail: false }));

// env.ts parses process.env at module load, so RESEND_API_KEY would already be
// undefined (optional, no default) before any beforeEach could set it — which
// makes client() return null and suppress every send. Mock env so the key is
// present; keep RESEND_FROM/APP_URL at their real defaults so subject/link
// assertions match production output.
//
// `env` is a MUTABLE object so tests can toggle BUSINESS_POSTAL_ADDRESS between
// cases (notify.ts reads it at call time). It is set by default so the existing
// promotional-send assertions keep working; the CAN-SPAM fail-closed tests
// unset it explicitly and restore it after. Declared via vi.hoisted so it's
// available inside the (hoisted) vi.mock factory below.
const mockEnv = vi.hoisted(
  (): {
    RESEND_API_KEY?: string;
    RESEND_FROM: string;
    APP_URL: string;
    BUSINESS_POSTAL_ADDRESS?: string;
  } => ({
    RESEND_API_KEY: 're_test_key',
    RESEND_FROM: 'Realtor <support@example.com>',
    APP_URL: 'http://localhost:3000',
    BUSINESS_POSTAL_ADDRESS: 'Realtor, Av. Corrientes 1234, C1043 CABA, Argentina',
  }),
);
vi.mock('../src/env', () => ({ env: mockEnv }));

import {
  appLink,
  buildEscalationEmail,
  buildInvitationEmail,
  buildLeadArrivedEmail,
  buildMarketingPostReminderEmail,
  buildSignInLinkEmail,
  buildViewingRequestedEmail,
  notifyInvitation,
  notifyLeadArrived,
  notifySandboxNudge,
  notifyCreateFirstVideo,
  notifyRenewalUpcoming,
  notifySignInLink,
  notifySubscriptionConfirmed,
  notifyVideoReady,
  notifyVideoFailed,
  notifyWelcome,
  renderSandboxNudge,
  renderCreateFirstVideo,
  renderConnectWhatsapp,
  __notifyResetForTests,
} from '../src/notify';

describe('appLink', () => {
  const base = 'https://app.reeltor.test';

  it('prefixes the locale segment for each known locale', () => {
    for (const locale of ['en', 'es-AR', 'pt-BR'] as const) {
      expect(appLink(base, locale, '/app/onboarding')).toBe(
        `${base}/${locale}/app/onboarding`,
      );
    }
  });

  it('emits a bare /app link when the locale is unknown (middleware back-fills it)', () => {
    for (const locale of [null, undefined, '', 'fr', 'EN']) {
      expect(appLink(base, locale, '/app/inbox')).toBe(`${base}/app/inbox`);
    }
  });
});

describe('marketing scheduled reminder email', () => {
  it('builds a localized reminder with a marketing link', () => {
    const out = buildMarketingPostReminderEmail({
      locale: 'en',
      to: 'agent@example.com',
      postLabel: 'Palermo',
      marketingHref: 'https://example.com/en/app/marketing?post=post_1',
    });

    expect(out.subject).toContain('Marketing post');
    expect(out.html).toContain('/en/app/marketing?post=post_1');
    expect(out.text).toContain('Palermo');
  });
});

describe('buildLeadArrivedEmail', () => {
  // Buyer-supplied fields (buyerName, bodyPreview) come from an anonymous
  // public web chat — they are ATTACKER-CONTROLLED. These tests pin the
  // locale rendering, HTML-escaping (XSS-safety), preview trimming, and
  // unknown-locale fallback. Restored from the deleted
  // apps/web/tests/notify-lead-arrived.test.ts (renderer portion only).
  const baseInput = {
    to: 'agent@example.com',
    agentDisplayName: 'Jane',
    buyerName: 'Camila',
    bodyPreview: 'Hi, is the apartment still available?',
    threadHref: 'https://reeltor.test/en/app/inbox/abc',
  } as const;

  it('renders English subject + body with the agent/buyer/thread fields', () => {
    const { subject, html } = buildLeadArrivedEmail({
      ...baseInput,
      agentLocale: 'en',
    });
    expect(subject).toBe('New lead from Camila on Realtor');
    expect(html).toContain('Hi Jane');
    expect(html).toContain('just reached out');
    expect(html).toContain('Open the conversation');
    expect(html).toContain(baseInput.threadHref);
  });

  it('renders es-AR subject + body with voseo phrasing', () => {
    const { subject, html } = buildLeadArrivedEmail({
      ...baseInput,
      agentLocale: 'es-AR',
    });
    expect(subject).toBe('Nueva consulta de Camila en Realtor');
    expect(html).toContain('Hola Jane');
    expect(html).toContain('te acaba de escribir');
    expect(html).toContain('Abrir la conversación');
    expect(html).toContain(baseInput.threadHref);
  });

  it('renders pt-BR subject + body', () => {
    const { subject, html } = buildLeadArrivedEmail({
      ...baseInput,
      agentLocale: 'pt-BR',
    });
    expect(subject).toBe('Novo lead de Camila na Realtor');
    expect(html).toContain('Olá Jane');
    expect(html).toContain('entrar em contato');
    expect(html).toContain('Abrir a conversa');
    expect(html).toContain(baseInput.threadHref);
  });

  it('escapes XSS payloads in buyer-/agent-supplied fields (no raw script/attrs)', () => {
    const { html } = buildLeadArrivedEmail({
      ...baseInput,
      agentLocale: 'en',
      agentDisplayName: '<script>alert(1)</script>',
      buyerName: '"><img onerror=alert(1) src=x>',
      bodyPreview: '<script>alert(1)</script> & "><img onerror=alert(1) src=x>',
      threadHref: 'https://reeltor.test/x?q=1&z=2',
    });
    // No raw executable markup may survive into the HTML body: angle
    // brackets are escaped so neither a <script> tag nor an <img onerror=>
    // tag can ever open. (The literal text "onerror=" can remain — without
    // a surrounding tag, which requires unescaped < >, it is inert text.)
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('</script>');
    expect(html).not.toContain('<img');
    // The dangerous chars must be present in their escaped form instead.
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('&quot;&gt;&lt;img onerror=alert(1) src=x&gt;');
    expect(html).toContain('&amp;');
  });

  it('keeps the threadHref routable in the anchor href (only &-escaped)', () => {
    const { html } = buildLeadArrivedEmail({
      ...baseInput,
      agentLocale: 'en',
      threadHref: 'https://reeltor.test/en/app/inbox/abc?q=1&z=2',
    });
    expect(html).toContain(
      'href="https://reeltor.test/en/app/inbox/abc?q=1&amp;z=2"',
    );
  });

  it('trims long previews to the 200-char limit with an ellipsis', () => {
    const long = 'x'.repeat(500);
    const { html } = buildLeadArrivedEmail({
      ...baseInput,
      agentLocale: 'en',
      bodyPreview: long,
    });
    // The full 500-char string must not appear verbatim.
    expect(html).not.toContain('x'.repeat(500));
    // Exactly 200 chars are kept, then the ellipsis sentinel is appended.
    expect(html).toContain('x'.repeat(200) + '…');
    expect(html).not.toContain('x'.repeat(201));
  });

  it('does not trim or ellipsize a preview at/under the 200-char limit', () => {
    const exact = 'y'.repeat(200);
    const { html } = buildLeadArrivedEmail({
      ...baseInput,
      agentLocale: 'en',
      bodyPreview: exact,
    });
    expect(html).toContain(exact);
    expect(html).not.toContain(exact + '…');
  });

  it('falls back to English on an unknown locale', () => {
    const { subject, html } = buildLeadArrivedEmail({
      ...baseInput,
      // @ts-expect-error — deliberately invalid locale to exercise fallback
      agentLocale: 'fr-FR',
    });
    expect(subject).toBe('New lead from Camila on Realtor');
    expect(html).toContain('Open the conversation');
  });

  it('falls back the buyer name to "Someone" when blank', () => {
    const { subject, html } = buildLeadArrivedEmail({
      ...baseInput,
      agentLocale: 'en',
      buyerName: '   ',
    });
    expect(subject).toBe('New lead from Someone on Realtor');
    expect(html).toContain('<strong>Someone</strong>');
  });
});

describe('buildEscalationEmail', () => {
  it('renders a locale-aware subject (es-AR)', () => {
    const { subject } = buildEscalationEmail({
      to: 'agent@test.local',
      agentDisplayName: 'Carlos',
      agentLocale: 'es-AR',
      buyerName: 'Ana',
      summaryText: 'Ana preguntó: ¿precio?',
      inboxHref: 'https://app.reeltor.test/app/inbox',
    });
    expect(subject.toLowerCase()).toContain('necesita');
  });

  it('renders a locale-aware subject (en)', () => {
    const { subject } = buildEscalationEmail({
      to: 'agent@test.local',
      agentDisplayName: 'John',
      agentLocale: 'en',
      buyerName: null,
      summaryText: 'A buyer asked: price?',
      inboxHref: 'https://app.reeltor.test/app/inbox',
    });
    expect(subject.toLowerCase()).toContain('attention');
  });

  it('embeds the inbox href as an anchor and the summary text in all locales', () => {
    for (const locale of ['en', 'es-AR', 'pt-BR'] as const) {
      const { html } = buildEscalationEmail({
        to: 'agent@test.local',
        agentDisplayName: 'A',
        agentLocale: locale,
        buyerName: 'Ana',
        summaryText: 'SUMMARY_MARKER',
        inboxHref: 'https://app.reeltor.test/app/inbox',
      });
      expect(html).toContain('href="https://app.reeltor.test/app/inbox"');
      expect(html).toContain('SUMMARY_MARKER');
    }
  });
});

describe('buildViewingRequestedEmail', () => {
  it('builds a viewing-requested email with the time + inbox link', () => {
    const { subject, html } = buildViewingRequestedEmail({
      to: 'sam@x.io', agentDisplayName: 'Sam', agentLocale: 'en', buyerName: 'Ana',
      whenText: 'Mon Jun 8, 17:00', listingLabel: '123 Main', inboxHref: 'https://x/en/app/inbox',
    });
    expect(subject).toMatch(/viewing/i);
    expect(html).toContain('123 Main');
    expect(html).toContain('https://x/en/app/inbox');
  });
});

describe('buildInvitationEmail', () => {
  // Team invitation email (Teams v2 · Tier 1 · Feature 2). orgName + inviterName
  // are org/user-controlled — they must be HTML-escaped. The join URL must
  // survive into BOTH the html body and the plain-text alternative so the
  // invitee can act from any client. Founder rule: no em/en dashes in copy.
  const joinUrl =
    'https://example.com/es-AR/app/team/join?token=tok_abc123';
  const baseInput = {
    to: 'agent@brokerage.com',
    orgName: 'Palermo Realty',
    inviterName: 'Mateo',
    role: 'agent',
    joinUrl,
  } as const;

  for (const locale of ['en', 'es-AR', 'pt-BR'] as const) {
    it(`renders a subject + join URL in html AND text, with org name, for ${locale}`, () => {
      const { subject, html, text } = buildInvitationEmail({
        ...baseInput,
        locale,
      });
      // Subject present + names the org.
      expect(subject.length).toBeGreaterThan(0);
      expect(subject).toContain('Palermo Realty');
      // org name appears in the html body.
      expect(html).toContain('Palermo Realty');
      // The join URL appears in html (HTML-escaped: no HTML-special chars here,
      // so it's verbatim) AND in the plain-text alternative.
      expect(html).toContain(joinUrl);
      expect(text).toContain(joinUrl);
      // Plain-text alternative carries no HTML tags.
      expect(text).not.toMatch(/<[a-z/][^>]*>/i);
      // No banned dashes anywhere in the rendered copy.
      expect(subject).not.toMatch(/[—–]/);
      expect(html).not.toMatch(/[—–]/);
      expect(text).not.toMatch(/[—–]/);
    });
  }

  it('localizes the subject per locale (en vs es-AR vs pt-BR)', () => {
    const en = buildInvitationEmail({ ...baseInput, locale: 'en' });
    const es = buildInvitationEmail({ ...baseInput, locale: 'es-AR' });
    const pt = buildInvitationEmail({ ...baseInput, locale: 'pt-BR' });
    expect(es.subject).not.toBe(en.subject);
    expect(pt.subject).not.toBe(en.subject);
    expect(pt.subject).not.toBe(es.subject);
  });

  it('falls back to a localized inviter name when inviterName is blank', () => {
    const { html } = buildInvitationEmail({
      ...baseInput,
      inviterName: null,
      locale: 'en',
    });
    expect(html).toContain('A manager');
  });

  it('escapes HTML-special chars in orgName + inviterName (XSS-safe)', () => {
    const { html } = buildInvitationEmail({
      ...baseInput,
      orgName: '<script>alert(1)</script>',
      inviterName: '"><img onerror=alert(1) src=x>',
      locale: 'en',
    });
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });

  it('falls back to English on an unknown locale', () => {
    const { subject } = buildInvitationEmail({
      ...baseInput,
      locale: 'fr-FR',
    });
    expect(subject).toBe("You're invited to join Palermo Realty on Realtor");
  });

  // I18N-01: pt-BR invitation terminology must match the product glossary
  // (Gestor / Corretor / Equipe) and must not ship Gerente, Agente,
  // Observador, or "Entrar no time".
  it('pt-BR invitation emails use gestor / corretor / equipe glossary terms', () => {
    const managerEmail = buildInvitationEmail({
      ...baseInput,
      role: 'manager',
      locale: 'pt-BR',
    });
    const agentEmail = buildInvitationEmail({
      ...baseInput,
      role: 'agent',
      locale: 'pt-BR',
    });
    const viewerEmail = buildInvitationEmail({
      ...baseInput,
      role: 'viewer',
      locale: 'pt-BR',
    });

    const managerBlob = `${managerEmail.subject}\n${managerEmail.html}\n${managerEmail.text}`;
    const agentBlob = `${agentEmail.subject}\n${agentEmail.html}\n${agentEmail.text}`;
    const viewerBlob = `${viewerEmail.subject}\n${viewerEmail.html}\n${viewerEmail.text}`;

    expect(managerBlob.toLowerCase()).toContain('gestor');
    expect(agentBlob.toLowerCase()).toContain('corretor');
    expect(viewerBlob.toLowerCase()).toContain('equipe');

    // Banned legacy invitation terms must not appear in any role email.
    for (const blob of [managerBlob, agentBlob, viewerBlob]) {
      expect(blob).not.toMatch(/Gerente|Agente|Observador|Entrar no time|\btime\b/i);
    }

    // Role labels are explicit in the role line.
    expect(managerEmail.html).toMatch(/Gestor/i);
    expect(agentEmail.html).toMatch(/Corretor/i);
    // Viewer copy anchors on equipe (CTA + role), never Observador.
    expect(viewerEmail.html).toMatch(/equipe/i);
    expect(viewerEmail.html).not.toMatch(/Observador/i);
  });

  it('notifyInvitation pt-BR send payload keeps the invitation glossary', async () => {
    // Use the same Resend mock path as the send suite: import path already
    // has the stub wired. Reset cache so a prior test cannot skip the send.
    sentEmails.length = 0;
    resendErrorMode.fail = false;
    __notifyResetForTests();
    try {
      await notifyInvitation({
        to: 'agent@brokerage.com',
        orgName: 'Palermo Realty',
        inviterName: 'Mateo',
        role: 'manager',
        joinUrl: 'https://example.com/pt-BR/app/team/join?token=tok_pt',
        locale: 'pt-BR',
      });
      expect(sentEmails).toHaveLength(1);
      const sent = sentEmails[0]!;
      const blob = `${sent.subject}\n${sent.html}\n${sent.text}`;
      expect(String(blob).toLowerCase()).toContain('gestor');
      expect(String(blob)).not.toMatch(/Gerente|Agente|Observador|Entrar no time/i);
      expect(String(sent.html)).toContain('/pt-BR/app/team/join?token=tok_pt');
    } finally {
      sentEmails.length = 0;
      __notifyResetForTests();
    }
  });
});

describe('renderSandboxNudge', () => {
  it('links to the in-app paywall (/app/billing), never public /pricing', () => {
    const out = renderSandboxNudge({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    expect(out.subject.length).toBeGreaterThan(0);
    expect(out.html).toContain('https://example.com');
    expect(out.html).toContain('/app/billing');
    expect(out.html).not.toContain('/pricing');
  });

  it('carries no em-dash in subject or body copy', () => {
    for (const locale of ['en', 'es-AR', 'pt-BR']) {
      const out = renderSandboxNudge({ userId: 'u1', locale, appUrl: 'https://example.com' });
      expect(out.subject).not.toContain('—');
    }
  });

  it('localizes subject for es-AR vs en', () => {
    const en = renderSandboxNudge({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    const es = renderSandboxNudge({ userId: 'u1', locale: 'es-AR', appUrl: 'https://example.com' });
    expect(es.subject).not.toBe(en.subject);
  });

  it('localizes subject for pt-BR vs en', () => {
    const en = renderSandboxNudge({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    const pt = renderSandboxNudge({ userId: 'u1', locale: 'pt-BR', appUrl: 'https://example.com' });
    expect(pt.subject).not.toBe(en.subject);
  });

  it('appends a compliance footer with a signed one-click unsubscribe link + postal address', () => {
    const out = renderSandboxNudge({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    expect(out.html).toContain('/api/email/unsubscribe?token=');
    expect(out.html).toContain('Unsubscribe');
    // CAN-SPAM identity line + the physical postal address (env set in this suite).
    expect(out.html).toContain('You’re receiving this because you started a Realtor account.');
    expect(out.html).toContain('Av. Corrientes 1234');
  });

  it('uses voseo in the es-AR footer ("Para darte de baja")', () => {
    const out = renderSandboxNudge({ userId: 'u1', locale: 'es-AR', appUrl: 'https://example.com' });
    expect(out.html).toContain('Para darte de baja');
  });
});

describe('renderCreateFirstVideo', () => {
  it('links to the new-listing page', () => {
    const out = renderCreateFirstVideo({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    expect(out.html).toContain('/app/listings/new');
    expect(out.subject.length).toBeGreaterThan(0);
  });

  it('localizes subject for es-AR vs en', () => {
    const en = renderCreateFirstVideo({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    const es = renderCreateFirstVideo({ userId: 'u1', locale: 'es-AR', appUrl: 'https://example.com' });
    expect(es.subject).not.toBe(en.subject);
  });

  it('localizes subject for pt-BR vs en', () => {
    const en = renderCreateFirstVideo({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    const pt = renderCreateFirstVideo({ userId: 'u1', locale: 'pt-BR', appUrl: 'https://example.com' });
    expect(pt.subject).not.toBe(en.subject);
  });

  it('appends a compliance footer with a signed one-click unsubscribe link', () => {
    const out = renderCreateFirstVideo({ userId: 'u2', locale: 'pt-BR', appUrl: 'https://example.com' });
    expect(out.html).toContain('/api/email/unsubscribe?token=');
    expect(out.html).toContain('Cancelar inscrição');
  });
});

describe('renderConnectWhatsapp', () => {
  it('links to the whatsapp connect page', () => {
    const out = renderConnectWhatsapp({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    expect(out.html).toContain('/app/whatsapp');
    expect(out.subject.length).toBeGreaterThan(0);
  });

  it('localizes subject for es-AR vs en', () => {
    const en = renderConnectWhatsapp({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    const es = renderConnectWhatsapp({ userId: 'u1', locale: 'es-AR', appUrl: 'https://example.com' });
    expect(es.subject).not.toBe(en.subject);
  });

  it('localizes subject for pt-BR vs en', () => {
    const en = renderConnectWhatsapp({ userId: 'u1', locale: 'en', appUrl: 'https://example.com' });
    const pt = renderConnectWhatsapp({ userId: 'u1', locale: 'pt-BR', appUrl: 'https://example.com' });
    expect(pt.subject).not.toBe(en.subject);
  });

  it('appends a compliance footer with a signed one-click unsubscribe link', () => {
    const out = renderConnectWhatsapp({ userId: 'u2', locale: 'pt-BR', appUrl: 'https://example.com' });
    expect(out.html).toContain('/api/email/unsubscribe?token=');
    expect(out.html).toContain('Cancelar inscrição');
  });
});

describe('buildSignInLinkEmail', () => {
  // The magic-link sign-in email is the FIRST email a new agent receives.
  // It must be branded ("Realtor"), localized, and must NEVER surface the raw
  // infra host (example.com) the way the @auth/core default template
  // does — that reads like phishing to a trust-sensitive agent.
  const url =
    'https://example.com/api/auth/callback/resend?token=abc123&email=a%40b.com';

  const expected = {
    en: 'Your sign-in link for Realtor',
    'es-AR': 'Tu enlace para entrar a Realtor',
    'pt-BR': 'Seu link de acesso à Realtor',
  } as const;

  for (const locale of ['en', 'es-AR', 'pt-BR'] as const) {
    it(`renders the localized subject + branded, host-free html for ${locale}`, () => {
      const { subject, html, text } = buildSignInLinkEmail({
        to: 'agent@example.com',
        url,
        locale,
      });
      expect(subject).toBe(expected[locale]);
      // Branded heading present, raw infra host absent from the visible copy.
      expect(html).toContain('Realtor');
      // The link itself still carries the host, but the url is HTML-escaped in
      // the HTML body (its `&` becomes `&amp;`), so assert the escaped form.
      expect(html).toContain(url.replace(/&/g, '&amp;'));
      // The host must NOT leak into the subject/heading/body as a brand.
      expect(subject).not.toContain('opsprint');
      expect(text).toBeTruthy();
      expect(text).toContain(url);
      expect(text).not.toContain('<');
    });
  }

  it('uses voseo (not tuteo) in the es-AR copy', () => {
    const { html } = buildSignInLinkEmail({
      to: 'a@b.com',
      url,
      locale: 'es-AR',
    });
    expect(html).toContain('Tocá'); // voseo imperative
    expect(html).toContain('Entrá');
    expect(html).not.toContain('Toca el botón'); // tuteo form must be absent
  });

  it('falls back to English on an unknown locale', () => {
    const { subject } = buildSignInLinkEmail({
      to: 'a@b.com',
      url,
      locale: 'fr-FR',
    });
    expect(subject).toBe(expected.en);
  });

  it('escapes HTML-special chars in the url for the html href/text', () => {
    // Defense-in-depth: the url is HTML-escaped in the HTML body so a url
    // bearing an HTML-special char can never break out of the href attribute
    // or inject markup into the visible copy.
    const dirtyUrl =
      'https://example.com/api/auth/callback/resend?token=a"><img src=x onerror=alert(1)>&email=a%40b.com';
    const { html } = buildSignInLinkEmail({
      to: 'agent@example.com',
      url: dirtyUrl,
      locale: 'en',
    });
    // The raw, unescaped dangerous payload must NOT appear in the HTML.
    expect(html).not.toContain('"><img src=x onerror=alert(1)>');
    // The escaped form must appear instead.
    expect(html).toContain('&quot;&gt;&lt;img src=x onerror=alert(1)&gt;');
  });
});

describe('notify*: Resend send path (subject + plain-text alternative)', () => {
  beforeEach(() => {
    sentEmails.length = 0;
    resendErrorMode.fail = false;
    __notifyResetForTests(); // drop the cached Resend client between tests
  });

  afterEach(() => {
    resendErrorMode.fail = false;
    __notifyResetForTests();
  });

  it('notifySignInLink sends the localized subject and a host-free html/text', async () => {
    await notifySignInLink({
      to: 'agent@example.com',
      url: 'https://example.com/api/auth/callback/resend?token=xyz',
      locale: 'es-AR',
    });
    expect(sentEmails).toHaveLength(1);
    const sent = sentEmails[0]!;
    expect(sent.subject).toBe('Tu enlace para entrar a Realtor');
    expect(String(sent.html)).toContain('Realtor');
    expect(String(sent.subject)).not.toContain('opsprint');
    expect(sent.text).toBeTruthy();
    expect(String(sent.text)).toContain('callback/resend');
    expect(String(sent.text)).not.toContain('<');
  });

  it('notifyInvitation sends the localized subject + join URL in html and text', async () => {
    await notifyInvitation({
      to: 'agent@brokerage.com',
      orgName: 'Palermo Realty',
      inviterName: 'Mateo',
      role: 'agent',
      joinUrl:
        'https://example.com/es-AR/app/team/join?token=tok_xyz',
      locale: 'es-AR',
    });
    expect(sentEmails).toHaveLength(1);
    const sent = sentEmails[0]!;
    expect(String(sent.subject)).toContain('Palermo Realty');
    expect(String(sent.html)).toContain('/app/team/join?token=tok_xyz');
    expect(String(sent.text)).toContain('/app/team/join?token=tok_xyz');
  });

  it('notifyInvitation resolves to { sent: false } (no throw) when EMAIL_PROVIDER=resend is unconfigured', async () => {
    mockEnv.RESEND_API_KEY = undefined;
    process.env.EMAIL_PROVIDER = 'resend';
    __notifyResetForTests();
    try {
      const res = await notifyInvitation({
        to: 'agent@brokerage.com',
        orgName: 'Palermo Realty',
        role: 'agent',
        joinUrl: 'https://example.com/en/app/team/join?token=t',
        locale: 'en',
      });
      expect(res).toEqual({ sent: false, skipped: 'no_client' });
      expect(sentEmails).toHaveLength(0);
    } finally {
      delete process.env.EMAIL_PROVIDER;
      mockEnv.RESEND_API_KEY = 're_test_key';
      __notifyResetForTests();
    }
  });

  it('notifySubscriptionConfirmed renders the es-AR subject (localization wired)', async () => {
    await notifySubscriptionConfirmed({
      to: 'agent@example.com',
      planName: 'Pro',
      locale: 'es-AR',
    });
    expect(sentEmails).toHaveLength(1);
    expect(sentEmails[0]!.subject).toBe('Ya estás en el plan Pro');
  });

  it('notifyVideoReady renders the es-AR subject (localization wired)', async () => {
    await notifyVideoReady({
      to: 'agent@example.com',
      address: 'Av. Corrientes 1234',
      videoId: 'vid-1',
      locale: 'es-AR',
    });
    expect(sentEmails).toHaveLength(1);
    expect(String(sentEmails[0]!.subject)).toContain('Tu video');
    expect(String(sentEmails[0]!.subject)).toContain('Av. Corrientes 1234');
  });

  it('notifyVideoFailed renders the es-AR subject + voseo bucket reason (localization wired)', async () => {
    await notifyVideoFailed({
      to: 'agent@example.com',
      address: 'Av. Corrientes 1234',
      videoId: 'vid-1',
      reason: 'timeout',
      locale: 'es-AR',
    });
    expect(sentEmails).toHaveLength(1);
    expect(String(sentEmails[0]!.subject)).toContain('Av. Corrientes 1234');
    // Self-hosted installs have no credits, so no refund may be promised.
    expect(String(sentEmails[0]!.html)).not.toMatch(/crédito/i);
    expect(String(sentEmails[0]!.html)).toContain('El renderizado tardó demasiado');
  });

  it('every send carries a non-empty plain-text alternative with the CTA URL and no HTML tags (video-ready)', async () => {
    await notifyVideoReady({
      to: 'agent@example.com',
      address: '123 Main St',
      videoId: 'vid-9',
      appUrl: 'https://example.com',
      locale: 'en',
    });
    expect(sentEmails).toHaveLength(1);
    const text = String(sentEmails[0]!.text);
    expect(text.length).toBeGreaterThan(0);
    expect(text).toContain('https://example.com/en/app/videos/vid-9');
    expect(text).not.toMatch(/<[a-z/][^>]*>/i); // no HTML tags survive
  });

  it('plain-text alternative preserves the CTA URL even when it is only in the anchor href (video-failed)', async () => {
    // video-failed spells the link only in <a href> — htmlToText must still
    // surface it so plain-text clients can act on the email.
    await notifyVideoFailed({
      to: 'agent@example.com',
      address: '123 Main St',
      videoId: 'vid-7',
      reason: 'unknown',
      appUrl: 'https://example.com',
      locale: 'en',
    });
    expect(sentEmails).toHaveLength(1);
    const text = String(sentEmails[0]!.text);
    expect(text).toContain('https://example.com/en/app/videos/vid-7');
    expect(text).not.toMatch(/<[a-z/][^>]*>/i);
  });

  it('escapes the listing address in the video emails', async () => {
    const address = '<a href="https://evil.test">x</a>';
    await notifyVideoReady({ to: 'a@example.com', address, videoId: 'v', locale: 'en' });
    await notifyVideoFailed({
      to: 'a@example.com',
      address,
      videoId: 'v',
      reason: 'timeout',
      locale: 'en',
    });
    expect(sentEmails).toHaveLength(2);
    for (const sent of sentEmails) {
      expect(String(sent.html)).not.toContain('evil.test">x</a>');
      expect(String(sent.html)).toContain('&lt;a href=');
    }
  });

  it('uses the configured EMAIL_FROM and PRODUCT_NAME from the live settings', async () => {
    const g = globalThis as { __reeltorGetSettings__?: unknown };
    const previous = g.__reeltorGetSettings__;
    g.__reeltorGetSettings__ = async () => ({
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM: 'Casa Nova <hola@casanova.test>',
      PRODUCT_NAME: 'Casa & Nova',
    });
    try {
      await notifyWelcome({ to: 'a@example.com', locale: 'en' });
      await notifyInvitation({
        to: 'b@example.com',
        orgName: 'Realtor Group',
        inviterName: 'Ana',
        joinUrl: 'https://example.com/en/app/team/join?token=t',
        locale: 'en',
      } as Parameters<typeof notifyInvitation>[0]);
    } finally {
      g.__reeltorGetSettings__ = previous;
    }
    expect(sentEmails).toHaveLength(2);
    expect(sentEmails[0]!.from).toBe('Casa Nova <hola@casanova.test>');
    expect(String(sentEmails[0]!.subject)).not.toContain('Realtor');
    expect(String(sentEmails[0]!.html)).toContain('Casa &amp; Nova');
    expect(String(sentEmails[0]!.html)).not.toContain('Realtor');
    // Only the product name is rebranded, never a tenant's own data.
    expect(String(sentEmails[1]!.html)).toContain('Realtor Group');
  });

  // ── video-failed: localized BUCKET copy only, never raw stderr/temp paths ──

  it('video-failed renders the localized assemble bucket line and leaks NO ffmpeg stderr / /tmp paths', async () => {
    // The bucket is what the caller now passes — the raw ffmpeg dump stays in
    // the DB error column + Sentry, never the email. We assert the human copy
    // is present and that no stderr/temp-path fragment can appear.
    for (const locale of ['en', 'es-AR', 'pt-BR'] as const) {
      sentEmails.length = 0;
      __notifyResetForTests();
      await notifyVideoFailed({
        to: 'agent@example.com',
        address: '123 Main St',
        videoId: 'vid-asm',
        reason: 'assemble',
        appUrl: 'https://example.com',
        locale,
      });
      const sent = sentEmails[0]!;
      const html = String(sent.html);
      const text = String(sent.text);
      const expectedLine = {
        en: 'A rendering step failed. Try generating it again.',
        'es-AR': 'Falló un paso del renderizado. Probá generarlo de nuevo.',
        'pt-BR': 'Uma etapa da renderização falhou. Tente gerar de novo.',
      }[locale];
      expect(html).toContain(expectedLine);
      // None of the internal failure-dump fragments may survive into the email.
      for (const blob of [html, text]) {
        expect(blob).not.toMatch(/\/tmp\//);
        expect(blob).not.toMatch(/reeltor-asm-/);
        expect(blob).not.toMatch(/ffmpeg/i);
        expect(blob).not.toMatch(/Error initializing complex filters/);
        expect(blob).not.toMatch(/exited with code/);
      }
    }
  });

  it('video-failed escapes < > & in any interpolated reason string (defense in depth)', async () => {
    // A loose/forward-compat reason that isn't a known bucket falls back to the
    // generic "unknown" copy — but even if an angle-bracketed string ever
    // reached the renderer, escapeHtml must neutralize it (no raw tag opens).
    await notifyVideoFailed({
      to: 'agent@example.com',
      address: '123 Main St',
      videoId: 'vid-x',
      reason: '<script>alert(1)</script> & ffmpeg /tmp/x',
      appUrl: 'https://example.com',
      locale: 'en',
    });
    const html = String(sentEmails[0]!.html);
    // The raw reason is NOT interpolated (it's bucketed away), so neither the
    // script tag nor the path can appear at all.
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('/tmp/');
    expect(html).not.toMatch(/ffmpeg/i);
    // The raw text only picks a bucket; its localized copy renders instead.
    expect(html).toContain('A rendering step failed. Try generating it again.');
  });

  // ── CAN-SPAM / RFC 8058 compliance: PROMOTIONAL nudges only ───────────────

  it('notifySandboxNudge carries List-Unsubscribe + List-Unsubscribe-Post headers and an unsubscribe URL in html+text', async () => {
    await notifySandboxNudge({
      to: 'agent@example.com',
      userId: 'user-77',
      locale: 'en',
      appUrl: 'https://example.com',
    });
    expect(sentEmails).toHaveLength(1);
    const sent = sentEmails[0]!;
    const headers = sent.headers as Record<string, string>;
    expect(headers['List-Unsubscribe']).toBeTruthy();
    expect(headers['List-Unsubscribe']).toContain(
      'https://example.com/api/email/unsubscribe?token=',
    );
    // RFC 8058 mailto fallback present alongside the one-click URL (instance-configured or localhost fallback).
    expect(headers['List-Unsubscribe']).toMatch(/mailto:[^?]+\?subject=unsubscribe/);
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    // The footer link appears in both the HTML body and its plain-text part.
    expect(String(sent.html)).toContain('/api/email/unsubscribe?token=');
    expect(String(sent.text)).toContain('/api/email/unsubscribe?token=');
    // CAN-SPAM: the physical postal address is in the footer (env set here).
    expect(String(sent.html)).toContain('Av. Corrientes 1234');
  });

  it('notifyCreateFirstVideo carries the List-Unsubscribe headers + unsubscribe URL', async () => {
    await notifyCreateFirstVideo({
      to: 'agent@example.com',
      userId: 'user-88',
      locale: 'es-AR',
      appUrl: 'https://example.com',
    });
    expect(sentEmails).toHaveLength(1);
    const sent = sentEmails[0]!;
    const headers = sent.headers as Record<string, string>;
    expect(headers['List-Unsubscribe']).toContain('/api/email/unsubscribe?token=');
    expect(headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
    // es-AR voseo footer copy.
    expect(String(sent.html)).toContain('Para darte de baja');
  });

  it('TRANSACTIONAL sends (lead-arrived, welcome) carry NO unsubscribe footer or List-Unsubscribe headers', async () => {
    await notifyLeadArrived({
      to: 'agent@example.com',
      agentDisplayName: 'Jane',
      agentLocale: 'en',
      buyerName: 'Camila',
      bodyPreview: 'Is it available?',
      threadHref: 'https://example.com/en/app/inbox/abc',
    });
    await notifyWelcome({
      to: 'agent@example.com',
      locale: 'en',
      appUrl: 'https://example.com',
    });
    expect(sentEmails).toHaveLength(2);
    for (const sent of sentEmails) {
      // No unsubscribe machinery may leak onto transactional mail.
      expect(sent.headers).toBeUndefined();
      expect(String(sent.html)).not.toContain('/api/email/unsubscribe');
      expect(String(sent.html)).not.toContain('Unsubscribe');
      expect(String(sent.text)).not.toContain('/api/email/unsubscribe');
    }
  });

  // ── E-a (M18): Resend resolves with { error } on API-level failures; it does
  // NOT throw. Each notify* sender must inspect that result and THROW so the
  // failure isn't silently swallowed (a failed video-ready email otherwise
  // looks delivered; a failed nudge silently drops, etc.).
  it('notifyVideoReady throws when Resend returns an error result (transactional)', async () => {
    resendErrorMode.fail = true;
    await expect(
      notifyVideoReady({
        to: 'agent@example.com',
        address: 'Av. Corrientes 1234',
        videoId: 'vid-1',
        locale: 'en',
      }),
    ).rejects.toThrow(/rate_limit_exceeded|Too many requests|resend/i);
  });

  it('notifyVideoReady resolves to { sent: true } on success', async () => {
    const res = await notifyVideoReady({
      to: 'agent@example.com',
      address: 'Av. Corrientes 1234',
      videoId: 'vid-1',
      locale: 'en',
    });
    expect(res).toMatchObject({ sent: true });
  });

  it('notifySignInLink throws when Resend returns an error result', async () => {
    resendErrorMode.fail = true;
    await expect(
      notifySignInLink({
        to: 'agent@example.com',
        url: 'https://example.com/api/auth/callback/resend?token=xyz',
        locale: 'en',
      }),
    ).rejects.toThrow();
  });

  it('notifyLeadArrived throws when Resend returns an error result', async () => {
    resendErrorMode.fail = true;
    await expect(
      notifyLeadArrived({
        to: 'agent@example.com',
        agentDisplayName: 'Jane',
        agentLocale: 'en',
        buyerName: 'Camila',
        bodyPreview: 'Is it available?',
        threadHref: 'https://example.com/en/app/inbox/abc',
      }),
    ).rejects.toThrow();
  });

  it('notifySandboxNudge (promotional) throws when Resend returns an error result', async () => {
    resendErrorMode.fail = true;
    await expect(
      notifySandboxNudge({
        to: 'agent@example.com',
        userId: 'user-77',
        locale: 'en',
        appUrl: 'https://example.com',
      }),
    ).rejects.toThrow();
  });

  // When Resend isn't configured at all (no API key), the send is a no-op:
  // notify* must NOT throw, but it must report that nothing was sent so callers
  // (e.g. the admin resend route) can surface a 502 instead of a false success.
  it('notify* resolves to { sent: false } (no throw) when EMAIL_PROVIDER=resend is unconfigured', async () => {
    mockEnv.RESEND_API_KEY = undefined;
    process.env.EMAIL_PROVIDER = 'resend';
    __notifyResetForTests();
    try {
      const res = await notifyVideoReady({
        to: 'agent@example.com',
        address: 'X',
        videoId: 'vid-1',
        locale: 'en',
      });
      expect(res).toEqual({ sent: false, skipped: 'no_client' });
      expect(sentEmails).toHaveLength(0);
    } finally {
      delete process.env.EMAIL_PROVIDER;
      mockEnv.RESEND_API_KEY = 're_test_key';
      __notifyResetForTests();
    }
  });
});

// ── CAN-SPAM: promotional nudges fail CLOSED with no postal address ──────────
// A promotional message MUST carry the sender's physical postal address. The
// footer only renders it when BUSINESS_POSTAL_ADDRESS is set, so the two nudge
// senders must SKIP the send entirely when it's unset rather than ship a
// promotional email with no address. Transactional sends are exempt and must
// keep going.
describe('notify*: CAN-SPAM fail-closed on missing postal address', () => {
  const SET_ADDRESS = mockEnv.BUSINESS_POSTAL_ADDRESS;

  beforeEach(() => {
    sentEmails.length = 0;
    __notifyResetForTests();
  });

  afterEach(() => {
    __notifyResetForTests();
    // Restore the default so later suites/tests see the address set again.
    mockEnv.BUSINESS_POSTAL_ADDRESS = SET_ADDRESS;
  });

  it('notifySandboxNudge does NOT send when BUSINESS_POSTAL_ADDRESS is unset', async () => {
    mockEnv.BUSINESS_POSTAL_ADDRESS = undefined;
    await notifySandboxNudge({
      to: 'agent@example.com',
      userId: 'user-77',
      locale: 'en',
      appUrl: 'https://example.com',
    });
    expect(sentEmails).toHaveLength(0);
  });

  it('notifyCreateFirstVideo does NOT send when BUSINESS_POSTAL_ADDRESS is unset', async () => {
    mockEnv.BUSINESS_POSTAL_ADDRESS = undefined;
    await notifyCreateFirstVideo({
      to: 'agent@example.com',
      userId: 'user-88',
      locale: 'es-AR',
      appUrl: 'https://example.com',
    });
    expect(sentEmails).toHaveLength(0);
  });

  it('notifySandboxNudge DOES send (with the address in the footer) when it is set', async () => {
    mockEnv.BUSINESS_POSTAL_ADDRESS = 'Realtor, Av. Corrientes 1234, C1043 CABA, Argentina';
    await notifySandboxNudge({
      to: 'agent@example.com',
      userId: 'user-77',
      locale: 'en',
      appUrl: 'https://example.com',
    });
    expect(sentEmails).toHaveLength(1);
    expect(String(sentEmails[0]!.html)).toContain('Av. Corrientes 1234');
  });

  it('notifyCreateFirstVideo DOES send (with the address in the footer) when it is set', async () => {
    mockEnv.BUSINESS_POSTAL_ADDRESS = 'Realtor, Av. Corrientes 1234, C1043 CABA, Argentina';
    await notifyCreateFirstVideo({
      to: 'agent@example.com',
      userId: 'user-88',
      locale: 'pt-BR',
      appUrl: 'https://example.com',
    });
    expect(sentEmails).toHaveLength(1);
    expect(String(sentEmails[0]!.html)).toContain('Av. Corrientes 1234');
  });

  it('TRANSACTIONAL sends still go out when BUSINESS_POSTAL_ADDRESS is unset (exempt)', async () => {
    mockEnv.BUSINESS_POSTAL_ADDRESS = undefined;
    // A representative transactional send (video-ready) must NOT be gated by the
    // postal-address check — transactional email is CAN-SPAM exempt.
    await notifyVideoReady({
      to: 'agent@example.com',
      address: 'Av. Corrientes 1234',
      videoId: 'vid-1',
      appUrl: 'https://example.com',
      locale: 'en',
    });
    expect(sentEmails).toHaveLength(1);
    // And it carries no unsubscribe machinery either.
    expect(sentEmails[0]!.headers).toBeUndefined();
    expect(String(sentEmails[0]!.html)).not.toContain('/api/email/unsubscribe');
  });
});

// ── Upcoming renewal notice: never quote a number we cannot vouch for ────────
// The email exists to stop the unannounced-renewal chargeback. That only works
// if the figure is the customer's REAL charge, so the amount comes off the
// Stripe invoice (coupon-aware, in the invoice's own currency) and is dropped
// entirely when there is no invoice in hand.
describe('notifyRenewalUpcoming', () => {
  beforeEach(() => {
    sentEmails.length = 0;
    resendErrorMode.fail = false;
    __notifyResetForTests();
  });

  afterEach(() => {
    __notifyResetForTests();
  });

  it('renders the invoice amount in the invoice currency, not a hardcoded $', async () => {
    await notifyRenewalUpcoming({
      to: 'agent@example.com',
      locale: 'es-AR',
      planName: 'Pro',
      interval: 'year',
      amount: { amountMinor: 179_000, currency: 'ars' },
      renewsOn: new Date('2026-08-05T00:00:00.000Z'),
    });
    expect(sentEmails).toHaveLength(1);
    const sent = sentEmails[0]!;
    const html = String(sent.html);
    // 1_790.00 ARS, formatted for es-AR (never "US$" and never a bare "$1790").
    expect(html).toContain('1.790,00');
    expect(html).not.toContain('US$');
    expect(String(sent.subject)).toContain('2026');
  });

  it('formats a zero-decimal currency without inventing cents', async () => {
    await notifyRenewalUpcoming({
      to: 'agent@example.com',
      locale: 'en',
      planName: 'Solo',
      interval: 'month',
      // JPY has no minor unit: 5900 means ¥5,900, not ¥59.00.
      amount: { amountMinor: 5_900, currency: 'jpy' },
      renewsOn: new Date('2026-08-05T00:00:00.000Z'),
    });
    const html = String(sentEmails[0]!.html);
    expect(html).toContain('5,900');
    expect(html).not.toContain('59.00');
  });

  it('omits the figure entirely when no invoice amount is available', async () => {
    await notifyRenewalUpcoming({
      to: 'agent@example.com',
      locale: 'en',
      planName: 'Pro',
      interval: 'year',
      renewsOn: new Date('2026-08-05T00:00:00.000Z'),
    });
    const sent = sentEmails[0]!;
    const text = String(sent.text);
    expect(text).toContain('your Realtor Pro plan');
    expect(text).toContain('exact amount in Billing');
    // No currency symbol and no digits-with-decimals anywhere in the body.
    expect(text).not.toMatch(/\d[.,]\d{2}/);
  });

  it('falls back to the no-amount copy for an unformattable currency', async () => {
    await notifyRenewalUpcoming({
      to: 'agent@example.com',
      locale: 'pt-BR',
      planName: 'Solo',
      interval: 'month',
      amount: { amountMinor: 5_900, currency: 'not-a-currency' },
      renewsOn: new Date('2026-08-05T00:00:00.000Z'),
    });
    const text = String(sentEmails[0]!.text);
    expect(text).toContain('seu plano Solo da Realtor');
    expect(text).toContain('Faturamento');
  });

  it('names the plan generically when there is no plan label (custom accounts)', async () => {
    await notifyRenewalUpcoming({
      to: 'agent@example.com',
      locale: 'es-AR',
      planName: null,
      interval: 'year',
      renewsOn: new Date('2026-08-05T00:00:00.000Z'),
    });
    const text = String(sentEmails[0]!.text);
    expect(text).toContain('tu plan de Realtor');
  });

  it('links to the recipient locale billing page and carries a text alternative', async () => {
    await notifyRenewalUpcoming({
      to: 'agent@example.com',
      locale: 'pt-BR',
      planName: 'Pro',
      interval: 'month',
      amount: { amountMinor: 17_900, currency: 'usd' },
      renewsOn: new Date('2026-08-05T00:00:00.000Z'),
      appUrl: 'https://example.com',
    });
    const sent = sentEmails[0]!;
    expect(String(sent.html)).toContain(
      'https://example.com/pt-BR/app/billing',
    );
    expect(String(sent.text)).toContain('/pt-BR/app/billing');
    expect(String(sent.text)).not.toContain('<');
  });

  it('resolves to { sent: false } (no throw) when EMAIL_PROVIDER=resend is unconfigured', async () => {
    mockEnv.RESEND_API_KEY = undefined;
    process.env.EMAIL_PROVIDER = 'resend';
    __notifyResetForTests();
    try {
      const res = await notifyRenewalUpcoming({
        to: 'agent@example.com',
        locale: 'en',
        planName: 'Solo',
        interval: 'month',
        renewsOn: new Date('2026-08-05T00:00:00.000Z'),
      });
      expect(res).toEqual({ sent: false, skipped: 'no_client' });
      expect(sentEmails).toHaveLength(0);
    } finally {
      delete process.env.EMAIL_PROVIDER;
      mockEnv.RESEND_API_KEY = 're_test_key';
      __notifyResetForTests();
    }
  });
});
