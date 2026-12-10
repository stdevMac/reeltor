import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi, beforeEach } from 'vitest';

// The join page runs three reads: the invitation (joined to its org + inviter)
// by token, the current user's active membership in that org, and (for valid
// pending invites) the active member count used for capacity projection.
const {
  inviteWhere,
  memberWhere,
  maxTeamMembers,
  countActiveMembers,
} = vi.hoisted(() => ({
  inviteWhere: vi.fn(),
  memberWhere: vi.fn(),
  maxTeamMembers: vi.fn(),
  countActiveMembers: vi.fn(),
}));

vi.mock('@reeltor/db', () => ({
  db: {
    select: () => ({
      from: () => ({
        innerJoin: () => ({
          leftJoin: () => ({ where: inviteWhere }),
          where: inviteWhere,
        }),
        where: memberWhere,
      }),
    }),
    delete: () => ({ where: () => ({ returning: () => Promise.resolve([]) }) }),
  },
  countActiveMembers,
  organizations: {
    id: 'id',
    name: 'name',
    ownerUserId: 'owner_user_id',
  },
  orgInvitations: {
    token: 'token',
    orgId: 'org_id',
    status: 'status',
    expiresAt: 'expires_at',
    role: 'role',
    invitedByUserId: 'invited_by_user_id',
  },
  orgMembers: {
    orgId: 'org_id',
    userId: 'user_id',
    status: 'status',
    role: 'role',
  },
  users: { id: 'id', name: 'name' },
}));

vi.mock('drizzle-orm', () => ({
  eq: vi.fn(() => 'eq'),
  and: vi.fn(() => 'and'),
}));

vi.mock('@/lib/ensure-user', () => ({
  ensureUser: vi.fn(async () => ({ id: 'user-1', email: 'me@test.local' })),
  ensureUserCached: vi.fn(async () => ({ id: 'user-1', email: 'me@test.local' })),
}));

vi.mock('@/lib/team-policy', () => ({
  maxTeamMembers,
}));

vi.mock('@/i18n/navigation', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));

/** Default mock: return key paths (optionally with vars) for cheap assertions. */
function keyPathTranslator() {
  return (key: string, vars?: Record<string, unknown>) =>
    vars ? `${key}:${JSON.stringify(vars)}` : key;
}

vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => keyPathTranslator()),
}));

// The client accept button renders as a marker on the server render path and
// surfaces the role-specific accept label for assertion.
vi.mock('./_join-button', () => ({
  JoinButton: ({
    accept,
    roleLabel,
  }: {
    accept: string;
    roleLabel?: string;
  }) => (
    <button
      data-testid="join-button"
      data-accept={accept}
      data-role-label={roleLabel ?? ''}
    />
  ),
}));

import JoinPage from './page';
import { formatLocalDate } from '@/lib/day-range';

const FUTURE = new Date(Date.now() + 24 * 60 * 60 * 1000);
const PAST = new Date(Date.now() - 60 * 1000);

const ROLE_CAPABILITY_KEY = {
  manager: 'join.capabilityManager',
  agent: 'join.capabilityAgent',
  viewer: 'join.capabilityViewer',
} as const;

const ROLE_LABEL_KEY = {
  manager: 'members.roleManager',
  agent: 'members.roleAgent',
  viewer: 'members.roleViewer',
} as const;

function pendingInvite(overrides: Record<string, unknown> = {}) {
  return {
    orgId: 'o1',
    status: 'pending',
    expiresAt: FUTURE,
    orgName: 'Palermo Realty',
    role: 'agent',
    ownerUserId: 'owner-1',
    inviterName: 'Mateo',
    ...overrides,
  };
}

async function renderPage(token?: string, locale = 'en') {
  const el = await JoinPage({
    params: Promise.resolve({ locale }),
    searchParams: Promise.resolve(token ? { token } : {}),
  });
  return renderToStaticMarkup(el);
}

describe('JoinPage', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    // Restore key-path translator after tests that swap in real en catalog copy.
    const { getTranslations } = await import('next-intl/server');
    vi.mocked(getTranslations).mockImplementation(
      async () => keyPathTranslator() as Awaited<ReturnType<typeof getTranslations>>,
    );
    memberWhere.mockResolvedValue([]);
    // Owner + headroom by default (1 of 50).
    countActiveMembers.mockResolvedValue(1);
    maxTeamMembers.mockReturnValue(50);
  });

  it('shows the accept CTA for a valid pending invite with headroom', async () => {
    inviteWhere.mockResolvedValue([pendingInvite()]);
    const html = await renderPage('tok_valid');
    expect(html).toContain('data-testid="join-button"');
    expect(html).toContain('join.title');
    expect(html).toContain('Palermo Realty');
    expect(html).not.toContain('data-testid="join-unavailable"');
    expect(countActiveMembers).toHaveBeenCalledWith('o1');
  });

  it.each(['manager', 'agent', 'viewer'] as const)(
    'shows %s role label, capabilities, inviter, and expiry before acceptance',
    async (role) => {
      inviteWhere.mockResolvedValue([
        pendingInvite({ role, inviterName: 'Mateo' }),
      ]);
      const html = await renderPage(`tok_${role}`);

      // Organization, inviter, localized role, honest capabilities, expiry.
      expect(html).toContain('Palermo Realty');
      expect(html).toContain('join.invitedByHeading');
      expect(html).toContain('Mateo');
      expect(html).toContain(ROLE_LABEL_KEY[role]);
      expect(html).toContain(ROLE_CAPABILITY_KEY[role]);
      expect(html).toContain('join.expiresHeading');
      // OSS has no per-seat Stripe billing disclosure.
      expect(html).not.toContain('data-testid="join-seat-impact"');
      // Role-specific accept CTA on the button projection.
      expect(html).toContain('data-testid="join-button"');
      expect(html).toContain('join.acceptAs');
      expect(maxTeamMembers).toHaveBeenCalled();
    },
  );

  it('uses Viewer read-only wording in the capability projection', async () => {
    inviteWhere.mockResolvedValue([pendingInvite({ role: 'viewer' })]);
    // Real i18n is mocked to keys; the production key must encode read-only intent.
    // Assert the dedicated capability key is rendered (catalog copy asserts separately).
    const html = await renderPage('tok_viewer');
    expect(html).toContain('join.capabilityViewer');
    expect(html).toContain('data-testid="join-role-capability"');
  });

  it('omits inviter line when inviter name is unavailable', async () => {
    inviteWhere.mockResolvedValue([
      pendingInvite({ inviterName: null, role: 'agent' }),
    ]);
    const html = await renderPage('tok_no_inviter');
    expect(html).not.toContain('join.invitedByHeading');
    expect(html).not.toContain('data-testid="join-inviter"');
    expect(html).toContain(ROLE_LABEL_KEY.agent);
  });

  it('renders invite expiry on the UTC calendar day, not the process TZ', async () => {
    // 02:00 UTC is the previous calendar day in America/Argentina/Buenos_Aires
    // (CI TZ). The invitee has no profile zone, so the label must stay on UTC.
    const expiresAt = new Date('2026-12-15T02:00:00.000Z');
    inviteWhere.mockResolvedValue([pendingInvite({ expiresAt })]);
    const html = await renderPage('tok_expiry_utc');
    const utcLabel = formatLocalDate('en-US', 'UTC', expiresAt, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
    });
    const baLabel = formatLocalDate(
      'en-US',
      'America/Argentina/Buenos_Aires',
      expiresAt,
      { year: 'numeric', month: 'short', day: 'numeric' },
    );
    expect(utcLabel).not.toBe(baLabel);
    expect(html).toContain('data-testid="join-expires"');
    expect(html).toContain(utcLabel);
    expect(html).not.toContain(baLabel);
    expect(html).toContain(expiresAt.toISOString());
  });

  it('shows the expired state up front for a pending invite past its expiry', async () => {
    inviteWhere.mockResolvedValue([
      pendingInvite({ expiresAt: PAST }),
    ]);
    const html = await renderPage('tok_expired');
    // No Accept button that can only fail; the dedicated expired copy instead.
    expect(html).not.toContain('data-testid="join-button"');
    expect(html).toContain('data-testid="join-expired-body"');
    expect(html).toContain('errors.invitation_expired');
    // Capacity projection is only for valid pending invites.
    expect(countActiveMembers).not.toHaveBeenCalled();
  });

  it('shows the invalid state for a non-pending invite', async () => {
    inviteWhere.mockResolvedValue([
      pendingInvite({ status: 'accepted' }),
    ]);
    const html = await renderPage('tok_used');
    expect(html).not.toContain('data-testid="join-button"');
    expect(html).toContain('join.invalidTitle');
    expect(html).toContain('/app'); // back-to-app link
  });

  it('shows a success state (team link) for an already-active manager, even on a consumed invite', async () => {
    // Brand-new user auto-accepted during sign-up, bounced back via callbackUrl.
    inviteWhere.mockResolvedValue([pendingInvite({ status: 'accepted' })]);
    memberWhere.mockResolvedValue([{ role: 'manager' }]);
    const html = await renderPage('tok_consumed');
    expect(html).toContain('data-testid="join-already-member"');
    expect(html).toContain('join.alreadyMemberTitle');
    expect(html).toContain('join.goToTeam');
    expect(html).toContain('/app/team');
    expect(html).not.toContain('join.invalidTitle');
    expect(html).not.toContain('data-testid="join-button"');
  });

  it('sends an already-active agent to the dashboard (no team page for agents)', async () => {
    inviteWhere.mockResolvedValue([pendingInvite({ status: 'accepted' })]);
    memberWhere.mockResolvedValue([{ role: 'agent' }]);
    const html = await renderPage('tok_consumed');
    expect(html).toContain('data-testid="join-already-member"');
    expect(html).toContain('join.backToApp');
    expect(html).not.toContain('join.goToTeam');
  });

  it('shows the invalid state when no token is present', async () => {
    const html = await renderPage(undefined);
    expect(inviteWhere).not.toHaveBeenCalled();
    expect(html).not.toContain('data-testid="join-button"');
    expect(html).toContain('join.invalidTitle');
    expect(html).toContain('data-testid="join-invalid-body"');
  });

  it('shows the invalid state when the token matches no invite', async () => {
    inviteWhere.mockResolvedValue([]);
    const html = await renderPage('tok_missing');
    expect(html).not.toContain('data-testid="join-button"');
    expect(html).toContain('join.invalidTitle');
  });

  it('withholds Accept and shows full copy when active count is at the seat cap', async () => {
    countActiveMembers.mockResolvedValue(50);
    inviteWhere.mockResolvedValue([pendingInvite()]);
    const html = await renderPage('tok_full');
    expect(html).not.toContain('data-testid="join-button"');
    expect(html).toContain('data-testid="join-unavailable"');
    expect(html).toContain('data-reason="full"');
    expect(html).toContain('join.unavailableFull');
    // Capacity message is opaque — no seat impact line, no doomed Accept.
    expect(html).not.toContain('join.seatImpact');
  });

  it('keeps role disclosure when capacity is blocked (no doomed Accept CTA)', async () => {
    countActiveMembers.mockResolvedValue(50);
    inviteWhere.mockResolvedValue([pendingInvite({ role: 'viewer' })]);
    const html = await renderPage('tok_full_viewer');
    expect(html).toContain('data-testid="join-disclosure"');
    expect(html).toContain(ROLE_LABEL_KEY.viewer);
    expect(html).toContain(ROLE_CAPABILITY_KEY.viewer);
    expect(html).not.toContain('data-testid="join-button"');
    expect(html).toContain('join.backToApp');
  });

  it('projects Accept when headroom exists even though a later race may still fail', async () => {
    // Render-time projection: 49 of 50 → CTA shown. Atomic accept remains the
    // final authority if another join fills the last seat after this render.
    countActiveMembers.mockResolvedValue(49);
    inviteWhere.mockResolvedValue([pendingInvite()]);
    const html = await renderPage('tok_race_window');
    expect(html).toContain('data-testid="join-button"');
    expect(html).not.toContain('data-testid="join-unavailable"');
    expect(countActiveMembers).toHaveBeenCalledWith('o1');
  });

  it('keeps the disclosure projection readable with labelled role region on narrow layout', async () => {
    inviteWhere.mockResolvedValue([pendingInvite({ role: 'viewer' })]);
    const html = await renderPage('tok_narrow');
    // Left-aligned disclosure (not center-only body text) so narrow phones
    // do not clip role / seat lines; region labelled for assistive tech.
    expect(html).toContain('data-testid="join-disclosure"');
    expect(html).toContain('text-left');
    // Both the region role AND the labelled heading id are required (AND, not OR).
    expect(html).toContain('role="region"');
    expect(html).toContain('aria-labelledby="join-disclosure-heading"');
    expect(html).toContain('id="join-disclosure-heading"');
    expect(html).toContain('join.detailsHeading');
  });

  it('disclosure dt terms are short labels, not duplicates of the full dd sentences', async () => {
    inviteWhere.mockResolvedValue([
      pendingInvite({ role: 'agent', inviterName: 'Mateo' }),
    ]);
    const html = await renderPage('tok_a11y_dl');

    // Parse into a real DOM so we can assert definition-list structure.
    const { Window } = await import('happy-dom');
    const win = new Window();
    const doc = win.document;
    doc.body.innerHTML = html;
    const region = doc.querySelector('[data-testid="join-disclosure"]');
    expect(region).toBeTruthy();

    const pairs: Array<{ dt: string; dd: string[] }> = [];
    for (const group of Array.from(region!.querySelectorAll('dl > div'))) {
      const dt = group.querySelector('dt')?.textContent?.trim() ?? '';
      const dds = Array.from(group.querySelectorAll('dd')).map(
        (el) => el.textContent?.trim() ?? '',
      );
      pairs.push({ dt, dd: dds });
    }

    // Every term must be a short label key (or short text), never equal to a dd.
    for (const { dt, dd } of pairs) {
      expect(dt.length).toBeGreaterThan(0);
      expect(dt.length).toBeLessThan(80);
      for (const value of dd) {
        expect(value.length).toBeGreaterThan(0);
        // Core a11y fix: do not duplicate the same full sentence in dt and dd.
        expect(dt).not.toBe(value);
      }
    }

    // Expected short-term keys present (mocked translator returns key paths).
    const dts = pairs.map((p) => p.dt);
    expect(dts).toEqual(
      expect.arrayContaining([
        'join.roleHeading',
        'join.invitedByHeading',
        'join.expiresHeading',
      ]),
    );

    // Inviter value is the name only (not a full "Invited by X" sentence).
    const inviterDd = doc.querySelector('[data-testid="join-inviter"]')
      ?.textContent;
    expect(inviterDd?.trim()).toBe('Mateo');
  });

  it('disclosure exposes real accessible names/descriptions from en catalog (not dt=dd)', async () => {
    // Swap the key-returning mock for real en join/members strings so we can
    // assert accessible names and descriptions the way assistive tech hears them.
    const { getTranslations } = await import('next-intl/server');
    vi.mocked(getTranslations).mockImplementation(async () => {
      return ((key: string, vars?: Record<string, unknown>) => {
        const parts = key.split('.');
        let cur: unknown = enMessages.team;
        for (const part of parts) {
          if (cur == null || typeof cur !== 'object') return key;
          cur = (cur as Record<string, unknown>)[part];
        }
        if (typeof cur !== 'string') return key;
        return cur.replace(/\{(\w+)\}/g, (_, name: string) =>
          String(vars?.[name] ?? `{${name}}`),
        );
      }) as Awaited<ReturnType<typeof getTranslations>>;
    });

    inviteWhere.mockResolvedValue([
      pendingInvite({ role: 'agent', inviterName: 'Mateo' }),
    ]);
    const html = await renderPage('tok_a11y_names', 'en');

    const { Window } = await import('happy-dom');
    const win = new Window();
    const doc = win.document;
    doc.body.innerHTML = html;

    const region = doc.querySelector('[data-testid="join-disclosure"]');
    expect(region).toBeTruthy();
    // Region accessible name comes from the labelled heading.
    const headingId = region!.getAttribute('aria-labelledby');
    expect(headingId).toBe('join-disclosure-heading');
    const heading = doc.getElementById(headingId!);
    expect(heading?.textContent?.trim()).toBe(enMessages.team.join.detailsHeading);

    const termOf = (testid: string) => {
      const dd = doc.querySelector(`[data-testid="${testid}"]`);
      const group = dd?.closest('div');
      const dt = group?.querySelector('dt')?.textContent?.trim() ?? '';
      const value = dd?.textContent?.trim() ?? '';
      return { dt, value };
    };

    const role = termOf('join-role-label');
    expect(role.dt).toBe(enMessages.team.join.roleHeading);
    expect(role.value).toBe(enMessages.team.members.roleAgent);
    expect(role.dt).not.toBe(role.value);

    const inviter = termOf('join-inviter');
    expect(inviter.dt).toBe(enMessages.team.join.invitedByHeading);
    expect(inviter.value).toBe('Mateo');
    expect(inviter.dt).not.toBe(inviter.value);

    const expires = doc.querySelector('[data-testid="join-expires"]');
    const expiresGroup = expires?.closest('div');
    const expiresDt = expiresGroup?.querySelector('dt')?.textContent?.trim();
    expect(expiresDt).toBe(enMessages.team.join.expiresHeading);
    expect(expires?.textContent?.trim()).not.toBe(expiresDt);
  });
});

import enMessages from '@reeltor/i18n/messages/en.json' with { type: 'json' };
import esARMessages from '@reeltor/i18n/messages/es-AR.json' with { type: 'json' };
import ptBRMessages from '@reeltor/i18n/messages/pt-BR.json' with { type: 'json' };

/**
 * Catalog contract: incomplete-pricing and role capability copy must stay
 * honest across all three locales (no invented USD amounts; Viewer is
 * read-only; seat impact names a billed member seat; interval suffixes are
 * localized; capacity/unavailable copy never leaks seat counts).
 */
describe('JoinPage i18n catalogs (INV-02)', () => {
  const catalogs = [
    ['en', enMessages],
    ['es-AR', esARMessages],
    ['pt-BR', ptBRMessages],
  ] as const;

  const expectedSuffixes = {
    en: { perMonth: '/mo', perYear: '/yr' },
    'es-AR': { perMonth: '/mes', perYear: '/año' },
    'pt-BR': { perMonth: '/mês', perYear: '/ano' },
  } as const;

  it.each(catalogs)(
    '%s disclosure term headings are short labels (not full-sentence duplicates)',
    (_locale, messages) => {
      const join = messages.team.join;
      const headings = [
        join.roleHeading,
        join.invitedByHeading,
        join.expiresHeading,
        join.seatHeading,
        join.availabilityHeading,
      ];
      for (const h of headings) {
        expect(typeof h).toBe('string');
        expect(h.length).toBeGreaterThan(1);
        expect(h.length).toBeLessThan(40);
        // Short terms must not contain the long capability/seat sentence shapes.
        expect(h).not.toMatch(/\{amount\}|\{name\}|\{date\}|\{org\}|\{role\}/);
      }
      // Distinct from the long seat impact value they label.
      expect(join.seatHeading).not.toBe(join.seatImpact);
      expect(join.seatImpact).toContain('{amount}');
      // No dead incomplete-amount key (unreachable under TeamPolicy.selfServe).
      expect(
        (join as Record<string, unknown>).seatImpactNoAmount,
      ).toBeUndefined();
    },
  );

  it.each(catalogs)(
    '%s owner seat_limit_reached stays owner-facing; invitee full copy contacts owner',
    (_locale, messages) => {
      const owner = messages.team.errors.seat_limit_reached ?? '';
      const invitee = messages.team.join.unavailableFull ?? '';
      expect(owner.length).toBeGreaterThan(10);
      expect(invitee.length).toBeGreaterThan(10);
      // Owner path: plan / upgrade / remove member semantics.
      expect(owner.toLowerCase()).toMatch(
        /plan|upgrade|mejor|remov|quit|vaga|lugar|seat|membro|miembro/,
      );
      // Invitee path: contact owner, not "your plan — upgrade or remove".
      expect(invitee.toLowerCase()).toMatch(
        /owner|dueño|dono|contact|contactá|contate/,
      );
      expect(invitee).not.toBe(owner);
      expect(invitee.toLowerCase()).not.toMatch(
        /your plan|tu plan|seu plano|upgrade or remove|quitá un miembro|remova um membro/,
      );
    },
  );

  it.each(catalogs)('%s viewer capability is explicitly read-only', (_locale, messages) => {
    const viewer = messages.team.join.capabilityViewer ?? '';
    expect(viewer.length).toBeGreaterThan(10);
    expect(viewer.toLowerCase()).toMatch(
      /read-only|read only|solo lectura|somente leitura|sólo lectura|solo-lectura/,
    );
  });

  it.each(catalogs)('%s priced seatImpact names a billed member seat', (_locale, messages) => {
    const impact = messages.team.join.seatImpact ?? '';
    expect(impact.length).toBeGreaterThan(10);
    expect(impact.toLowerCase()).toMatch(
      /billed member seat|lugar facturado|vaga cobrada|asiento|membro/,
    );
    expect(impact).toContain('{amount}');
  });

  it.each(catalogs)(
    '%s localizes monthly and annual seat suffixes (no English-only hardcode)',
    (locale, messages) => {
      const join = messages.team.join;
      const expected = expectedSuffixes[locale];
      expect(join.perMonth).toBe(expected.perMonth);
      expect(join.perYear).toBe(expected.perYear);
      // Monthly/annual keys must differ so year billing never reuses /mo copy.
      expect(join.perMonth).not.toBe(join.perYear);
    },
  );

  it.each(catalogs)(
    '%s capacity/unavailable messages avoid leaking member counts',
    (_locale, messages) => {
      const join = messages.team.join;
      for (const key of [
        'unavailableLapsed',
        'unavailableIneligible',
        'unavailableFull',
      ] as const) {
        const text = join[key] ?? '';
        expect(text.length).toBeGreaterThan(20);
        // No "N of M" / seat arithmetic leakage.
        expect(text).not.toMatch(/\d+\s*\/\s*\d+/);
        expect(text).not.toMatch(/\b\d+\s+of\s+\d+\b/i);
        expect(text.toLowerCase()).toMatch(
          /owner|manager|gestor|administrador|gerente|dueño|dono|plan|suscrip|assinat|seat|lugar|vaga|ventas|sales|vendas/,
        );
      }
    },
  );
});
