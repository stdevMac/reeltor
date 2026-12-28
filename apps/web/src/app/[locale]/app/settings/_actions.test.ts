import { describe, it, expect, vi, beforeEach } from 'vitest';

const checkUploadedObjectSizeMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const getAppAccessMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ entitledPlan: 'solo' }),
);
// Solo (no active org) resolves to just the actor — matches
// resolveMemberUserIds' real contract (packages/db/src/org.ts).
const resolveMemberUserIdsMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(['u1']),
);
const dbWhereMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
// Typed params so a test can assert WHICH member ids the allowance query is
// scoped to (a leak here would count another workspace's entries).
const inArrayMock = vi.hoisted(() =>
  vi.fn((_column: unknown, _values: readonly string[]) => 'MOCK_IN_ARRAY'),
);
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);
// settleAgentKnowledge's transaction: the pool lock, the in-transaction
// recount (member ids, then their agent_profile rows) and the single
// agent_knowledge write. `db` above stays the pre-flight snapshot reader, so
// the two counts can be primed independently — which is exactly the race.
const lockWorkspaceTransitionMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(undefined),
);
const resolveWorkspaceScopeMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue({ kind: 'personal', userId: 'u1' }),
);
const txExecuteMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const txSelectWhereMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const txUpdateWhereMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
const txUpdateSetMock = vi.hoisted(() =>
  vi.fn((_values: unknown) => ({ where: txUpdateWhereMock })),
);
const dbTransactionMock = vi.hoisted(() =>
  vi.fn(async (run: (tx: unknown) => unknown) =>
    run({
      execute: txExecuteMock,
      select: () => ({ from: () => ({ where: txSelectWhereMock }) }),
      update: () => ({ set: txUpdateSetMock }),
    }),
  ),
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
vi.mock('@reeltor/listings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@reeltor/listings')>();
  return {
    ...actual,
    upsertAgentProfile: vi.fn().mockResolvedValue({ id: 'p1' }),
    getAgentProfileByUserId: vi.fn().mockResolvedValue({
      personalWhatsappE164: null,
    }),
    AgentProfileSlugTakenError: class extends Error {},
  };
});
vi.mock('@/lib/team-access', () => ({
  getAppAccess: getAppAccessMock,
}));
vi.mock('@/lib/upload-object-size', () => ({
  checkUploadedObjectSize: checkUploadedObjectSizeMock,
}));
const getPairedWorkPhoneMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/paired-work-phone', () => ({
  getPairedWorkPhone: (...args: unknown[]) => getPairedWorkPhoneMock(...args),
}));
// inArray is real drizzle-orm; stub only it so it never has to build SQL out
// of the plain-object `agentProfile` mock below (which isn't a real Column).
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return { ...actual, inArray: inArrayMock };
});
const setPortalFeedEnabledMock = vi.hoisted(() => vi.fn());
vi.mock('@reeltor/db', () => ({
  getEntitlements: (plan: string | null) => ({
    knowledgeEntries: plan === 'pro' ? 50 : 10,
  }),
  setPortalFeedEnabled: setPortalFeedEnabledMock,
  resolveMemberUserIds: resolveMemberUserIdsMock,
  resolveWorkspaceScope: resolveWorkspaceScopeMock,
  lockWorkspaceTransition: lockWorkspaceTransitionMock,
  agentProfile: { userId: 'user_id', agentKnowledge: 'agent_knowledge' },
  orgMembers: { userId: 'user_id', orgId: 'org_id', status: 'status' },
  db: {
    select: () => ({
      from: () => ({
        where: dbWhereMock,
      }),
    }),
    transaction: dbTransactionMock,
  },
}));

import { saveAgentProfileAction } from './_actions';
import { getAgentProfileByUserId, upsertAgentProfile } from '@reeltor/listings';
import { redirect } from 'next/navigation';

// Default: non-viewer (guard resolves), Solo plan, no teammates. Individual
// tests override to throw / change plan / add other members.
beforeEach(() => {
  assertNotViewerMock.mockReset();
  assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
  getAppAccessMock.mockReset();
  getAppAccessMock.mockResolvedValue({ entitledPlan: 'solo' });
  resolveMemberUserIdsMock.mockReset();
  resolveMemberUserIdsMock.mockResolvedValue(['u1']);
  dbWhereMock.mockReset();
  dbWhereMock.mockResolvedValue([]);
  inArrayMock.mockClear();
  lockWorkspaceTransitionMock.mockClear();
  resolveWorkspaceScopeMock.mockReset();
  resolveWorkspaceScopeMock.mockResolvedValue({ kind: 'personal', userId: 'u1' });
  txExecuteMock.mockClear();
  txSelectWhereMock.mockReset();
  txSelectWhereMock.mockResolvedValue([]);
  txUpdateSetMock.mockClear();
  txUpdateWhereMock.mockClear();
  dbTransactionMock.mockClear();
  getPairedWorkPhoneMock.mockReset();
  getPairedWorkPhoneMock.mockResolvedValue(null);
});

/** One agent_profile row as the allowance query reads it (user_id is unique). */
function knowledgeRow(userId: string, count: number) {
  return {
    userId,
    agentKnowledge: Array.from({ length: count }, (_, i) => `${userId} fact ${i}`),
  };
}

/**
 * Prime BOTH reads of the workspace pool with the same rows: the pre-flight
 * snapshot (resolveKnowledgeAllowance, over `db`) and settleAgentKnowledge's
 * recount (inside its transaction). Pass `orgId` to model a Team, whose
 * recount resolves the ACTIVE member ids first. Priming them separately is
 * what lets a test model the race — see the in-transaction suite below.
 */
function poolRows(
  rows: Array<{ userId: string; agentKnowledge: string[] }>,
  opts: { memberIds?: string[]; orgId?: string } = {},
) {
  const memberIds = opts.memberIds ?? ['u1'];
  resolveMemberUserIdsMock.mockResolvedValueOnce(memberIds);
  dbWhereMock.mockResolvedValueOnce(rows);
  if (opts.orgId) {
    resolveWorkspaceScopeMock.mockResolvedValueOnce({
      kind: 'organization',
      orgId: opts.orgId,
      actorUserId: 'u1',
      role: 'manager',
    });
    txSelectWhereMock.mockResolvedValueOnce(
      memberIds.map((userId) => ({ userId })),
    );
  }
  txSelectWhereMock.mockResolvedValueOnce(rows);
}

/** What settleAgentKnowledge actually persisted — the ONLY writer of
 *  agent_knowledge — or null when the gate refused and never wrote. */
function persistedKnowledge(): string[] | null {
  const call = txUpdateSetMock.mock.calls.at(-1);
  return call ? (call[0] as { agentKnowledge: string[] }).agentKnowledge : null;
}

function knowledgeLines(count: number, prefix = 'fact'): string {
  return Array.from({ length: count }, (_, i) => `${prefix} ${i}`).join('\n');
}

function baseForm(): FormData {
  // Minimum valid input so zod validation passes (slug pattern + displayName length).
  const fd = new FormData();
  fd.set('slug', 'test-agent');
  fd.set('displayName', 'Test Agent');
  fd.set('personalWhatsappE164', '+5491133334444');
  fd.append('languages', 'es-AR');
  return fd;
}

describe('saveAgentProfileAction — portal feed', () => {
  it('turns the public feed on and off with the checkbox', async () => {
    const on = baseForm();
    on.set('portalFeed', '1');
    await saveAgentProfileAction('en', on).catch(() => {});
    expect(setPortalFeedEnabledMock).toHaveBeenLastCalledWith(expect.anything(), true);
    await saveAgentProfileAction('en', baseForm()).catch(() => {});
    expect(setPortalFeedEnabledMock).toHaveBeenLastCalledWith(expect.anything(), false);
  });
});

describe('saveAgentProfileAction — webChatAiEnabled', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('persists webChatAiEnabled=true when the checkbox is present', async () => {
    const fd = baseForm();
    fd.set('webChatAi', '1');
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ webChatAiEnabled: true }),
    );
  });

  it('persists webChatAiEnabled=false when the checkbox is absent', async () => {
    const fd = baseForm(); // no webChatAi field
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ webChatAiEnabled: false }),
    );
  });
});

describe('saveAgentProfileAction — optional personal WhatsApp (H6)', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('saves settings when the personal WhatsApp number is omitted', async () => {
    const fd = baseForm();
    fd.delete('personalWhatsappE164'); // agent onboarded without a number
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      // empty → undefined so upsertAgentProfile leaves the column untouched
      expect.objectContaining({ personalWhatsappE164: undefined }),
    );
    expect(redirect).not.toHaveBeenCalledWith(
      expect.stringContaining('error=invalid_phone'),
    );
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('saved=1'));
  });

  it('saves settings when the personal WhatsApp number is an empty string', async () => {
    const fd = baseForm();
    fd.set('personalWhatsappE164', '');
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ personalWhatsappE164: undefined }),
    );
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('saved=1'));
  });

  it.each([
    ['US', '(305) 555-1234', '+13055551234'],
    ['AR', '11 3333-4444', '+5491133334444'],
    ['BR', '+55 11 93333-4444', '+5511933334444'],
  ])('takes a %s number the way people write it', async (market, typed, stored) => {
    const fd = baseForm();
    fd.set('market', market);
    fd.set('personalWhatsappE164', typed);
    await saveAgentProfileAction('en', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ personalWhatsappE164: stored }),
    );
  });

  it('still rejects a malformed (non-empty) personal WhatsApp number', async () => {
    const fd = baseForm();
    fd.set('personalWhatsappE164', 'not-a-phone');
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    const refused = await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'invalid_phone' });
  });

  it('still persists a valid personal WhatsApp number', async () => {
    const fd = baseForm(); // includes +5491133334444
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ personalWhatsappE164: '+5491133334444' }),
    );
  });

  it('rejects personal WhatsApp equal to the paired work number', async () => {
    getPairedWorkPhoneMock.mockResolvedValue('+5491133334444');
    const fd = baseForm();
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    const refused = await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'same_number' });
  });

  it('still saves other settings when personal already matches the work number', async () => {
    getPairedWorkPhoneMock.mockResolvedValue('+5491133334444');
    vi.mocked(getAgentProfileByUserId).mockResolvedValueOnce({
      personalWhatsappE164: '+5491133334444',
    } as never);
    const fd = baseForm();
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ personalWhatsappE164: '+5491133334444' }),
    );
  });

  it('saves a personal number that is distinct from the work number', async () => {
    getPairedWorkPhoneMock.mockResolvedValue('+5491100000000');
    const fd = baseForm();
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ personalWhatsappE164: '+5491133334444' }),
    );
  });
});

describe('saveAgentProfileAction — avatar key tenant isolation (IDOR)', () => {
  beforeEach(() => {
    vi.mocked(upsertAgentProfile).mockClear();
    checkUploadedObjectSizeMock.mockReset();
    checkUploadedObjectSizeMock.mockResolvedValue({
      ok: true,
      sizeBytes: 1024,
    });
  });

  it("rejects a foreign tenant's avatarR2Key and does not persist it", async () => {
    const fd = baseForm();
    fd.set('avatarR2Key', 'uploads/other-tenant/abc-photo.jpg');
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    const refused = await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'generic' });
    expect(redirect).not.toHaveBeenCalledWith(
      expect.stringContaining('saved=1'),
    );
  });

  it("persists the caller's own avatarR2Key", async () => {
    const fd = baseForm();
    fd.set('avatarR2Key', 'uploads/u1/abc-photo.jpg');
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ avatarR2Key: 'uploads/u1/abc-photo.jpg' }),
    );
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('saved=1'));
  });

  it('saves when the avatar is the one already on the profile', async () => {
    vi.mocked(getAgentProfileByUserId).mockResolvedValueOnce({
      avatarR2Key: 'seed/demo/ar/agent-avatar.png',
    } as never);
    const fd = baseForm();
    fd.set('avatarR2Key', 'seed/demo/ar/agent-avatar.png');
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    await saveAgentProfileAction('es-AR', fd);
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('saved=1'));
  });

  it("rejects an over-cap avatarR2Key and does not persist it", async () => {
    checkUploadedObjectSizeMock.mockResolvedValueOnce({
      ok: false,
      error: 'file_too_large',
      status: 413,
      maxBytes: 100,
      gotBytes: 101,
    });
    const fd = baseForm();
    fd.set('avatarR2Key', 'uploads/u1/huge-photo.jpg');
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();

    const refused = await saveAgentProfileAction('es-AR', fd);

    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'generic' });
    expect(redirect).not.toHaveBeenCalledWith(
      expect.stringContaining('saved=1'),
    );
  });

  it('still saves when no avatarR2Key is provided', async () => {
    const fd = baseForm(); // no avatarR2Key field
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalled();
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('saved=1'));
  });
});

describe('saveAgentProfileAction — rental requisitos', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('persists rental requirements when fields are filled', async () => {
    const fd = baseForm();
    fd.set('rentalIncomeMultiple', '3');
    fd.append('rentalGuarantees', 'garantia_propietaria');
    fd.append('rentalGuarantees', 'finaer');
    fd.set('rentalGuaranteesExtra', '["recibo de sueldo"]');
    fd.set('rentalUpfrontMonths', '3.5');
    fd.set('rentalPets', 'no');
    fd.set('rentalOtherConditions', 'Contrato 24 meses');
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        rentalRequirements: {
          incomeMultiple: 3,
          acceptedGuarantees: ['garantia_propietaria', 'finaer', 'recibo de sueldo'],
          upfrontMonths: 3.5,
          petsAllowed: false,
          otherConditions: 'Contrato 24 meses',
        },
      }),
    );
  });

  it('persists null when all rental fields are empty', async () => {
    const fd = baseForm();
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({ rentalRequirements: null }),
    );
  });

  it('returns invalid_rental_requirements on out-of-range income multiple', async () => {
    const fd = baseForm();
    fd.set('rentalIncomeMultiple', '99');
    const { redirect } = await import('next/navigation');
    const refused = await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'invalid_rental_requirements' });
  });
});

describe('saveAgentProfileAction — agent knowledge (D1)', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('persists parsed knowledge entries', async () => {
    const fd = baseForm();
    fd.set('agentKnowledge', 'Acepto mascotas\nCochera +$50');
    await saveAgentProfileAction('es-AR', fd);
    expect(persistedKnowledge()).toEqual(['Acepto mascotas', 'Cochera +$50']);
  });

  it('writes the entries only through the pool-locked settlement', async () => {
    // The profile upsert must NOT carry agent_knowledge: it holds only the
    // actor's own workspace lock, so writing the column there would put the
    // shared-pool count back outside the gate that decides it.
    const fd = baseForm();
    fd.set('agentKnowledge', 'Acepto mascotas');
    await saveAgentProfileAction('es-AR', fd);
    const payload = vi.mocked(upsertAgentProfile).mock.calls.at(-1)![1] as {
      agentKnowledge?: string[];
    };
    expect(payload.agentKnowledge).toBeUndefined();
    expect(persistedKnowledge()).toEqual(['Acepto mascotas']);
  });

  it('passes [] when the knowledge field is empty (clears the column)', async () => {
    const fd = baseForm();
    await saveAgentProfileAction('es-AR', fd);
    expect(persistedKnowledge()).toEqual([]);
  });

  it('returns knowledge_too_many when over the workspace cap (50)', async () => {
    const fd = baseForm();
    fd.set(
      'agentKnowledge',
      Array.from({ length: 51 }, (_, i) => `fact ${i}`).join('\n'),
    );
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    const refused = await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'knowledge_too_many' });
  });
});

describe('saveAgentProfileAction — workspace knowledge cap (50 entries)', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('honors up to 50 entries in OSS workspaces', async () => {
    const fd = baseForm();
    fd.set(
      'agentKnowledge',
      Array.from({ length: 40 }, (_, i) => `fact ${i}`).join('\n'),
    );
    await saveAgentProfileAction('es-AR', fd);
    expect(persistedKnowledge()).toHaveLength(40);
  });
});

describe('saveAgentProfileAction — knowledge cap is workspace-scoped for Team', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('scopes the allowance query to the actor alone for a Solo user', async () => {
    const fd = baseForm();
    fd.set('agentKnowledge', 'Acepto mascotas');
    await saveAgentProfileAction('es-AR', fd);
    // One pre-flight round trip on `db`, and neither it nor the settlement's
    // recount can ever see another workspace's rows.
    expect(dbWhereMock).toHaveBeenCalledTimes(1);
    expect(inArrayMock).toHaveBeenCalledTimes(2); // pre-flight + in-transaction
    for (const call of inArrayMock.mock.calls) {
      expect(call[1]).toEqual(['u1']);
    }
  });

  it("shrinks this member's headroom by teammates' existing entries", async () => {
    getAppAccessMock.mockResolvedValueOnce({ entitledPlan: 'pro' }); // cap 50
    // teammates already use 45 of the 50-entry workspace cap → 5 left
    poolRows([knowledgeRow('u2', 20), knowledgeRow('u3', 25)], {
      memberIds: ['u1', 'u2', 'u3'],
      orgId: 'org-7',
    });
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(6));
    const { redirect } = await import('next/navigation');
    vi.mocked(redirect).mockClear();
    const refused = await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'knowledge_too_many' });
  });

  it('allows this member to fill exactly the remaining workspace headroom', async () => {
    getAppAccessMock.mockResolvedValueOnce({ entitledPlan: 'pro' }); // cap 50
    poolRows([knowledgeRow('u2', 20), knowledgeRow('u3', 25)], {
      memberIds: ['u1', 'u2', 'u3'],
      orgId: 'org-7',
    }); // 45 used → 5 left
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(5));
    await saveAgentProfileAction('es-AR', fd);
    expect(persistedKnowledge()).toHaveLength(5);
  });
});

// The read-then-write race the pre-flight snapshot cannot close: two teammates
// both read "5 of the pool left" and both save. Only the recount inside
// settleAgentKnowledge's locked transaction decides — these tests prove it by
// letting the two counts disagree.
describe('saveAgentProfileAction — the in-transaction recount decides', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  /** Pre-flight sees an empty Pro pool; by the time the settlement runs, a
   *  teammate has committed 45 of the 50 entries. */
  function teammateWinsTheRace() {
    getAppAccessMock.mockResolvedValueOnce({ entitledPlan: 'pro' });
    resolveMemberUserIdsMock.mockResolvedValueOnce(['u1', 'u2']);
    dbWhereMock.mockResolvedValueOnce([]); // stale snapshot: pool looks free
    resolveWorkspaceScopeMock.mockResolvedValueOnce({
      kind: 'organization',
      orgId: 'org-7',
      actorUserId: 'u1',
      role: 'manager',
    });
    txSelectWhereMock.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
    txSelectWhereMock.mockResolvedValueOnce([knowledgeRow('u2', 45)]);
  }

  it('refuses a save the stale snapshot would have allowed', async () => {
    teammateWinsTheRace();
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(6)); // 6 > the 5 that are left
    vi.mocked(redirect).mockClear();

    const refused = await saveAgentProfileAction('es-AR', fd);

    // Nothing was written to the pool, and the agent gets the same message the
    // pre-flight check would have given them.
    expect(persistedKnowledge()).toBeNull();
    expect(refused).toEqual({ error: 'knowledge_too_many' });
    expect(redirect).not.toHaveBeenCalledWith(
      expect.stringContaining('saved=1'),
    );
  });

  it('still saves the non-knowledge settings when the pool gate refuses', async () => {
    // The knowledge write is the only thing the gate rolls back: a full team
    // pool must never stop an agent from saving their brand or AI settings.
    teammateWinsTheRace();
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(6));
    fd.set('aiName', 'Sofia');
    fd.set('palettePrimary', '#123456');

    await saveAgentProfileAction('es-AR', fd);

    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        aiName: 'Sofia',
        palette: expect.objectContaining({ primary: '#123456' }),
      }),
    );
  });

  it('admits the save when the recount still leaves room', async () => {
    getAppAccessMock.mockResolvedValueOnce({ entitledPlan: 'pro' });
    resolveMemberUserIdsMock.mockResolvedValueOnce(['u1', 'u2']);
    dbWhereMock.mockResolvedValueOnce([]);
    resolveWorkspaceScopeMock.mockResolvedValueOnce({
      kind: 'organization',
      orgId: 'org-7',
      actorUserId: 'u1',
      role: 'manager',
    });
    txSelectWhereMock.mockResolvedValueOnce([{ userId: 'u1' }, { userId: 'u2' }]);
    txSelectWhereMock.mockResolvedValueOnce([knowledgeRow('u2', 44)]); // 6 left
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(6));
    vi.mocked(redirect).mockClear();

    await saveAgentProfileAction('es-AR', fd);

    expect(persistedKnowledge()).toHaveLength(6);
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('saved=1'));
  });

  it('serializes on the org-keyed pool lock, taken before the recount', async () => {
    teammateWinsTheRace();
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(1));

    await saveAgentProfileAction('es-AR', fd);

    expect(lockWorkspaceTransitionMock).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
    );
    expect(txExecuteMock).toHaveBeenCalledTimes(1);
    expect(
      txExecuteMock.mock.invocationCallOrder[0]!,
    ).toBeLessThan(txSelectWhereMock.mock.invocationCallOrder[0]!);
  });
});

// The hard-lockout regression: the settings form re-posts the member's ENTIRE
// saved list on every save, so capping at bare headroom made a member whose own
// rows already exceed it unable to save ANY setting. PRICING.md: pre-existing
// rows stay editable, nothing is silently demoted, but no growth past the cap.
describe('saveAgentProfileAction — knowledge no-growth floor', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  /** Pro workspace (cap 50): this member has 30 saved, a teammate 25 → headroom 25. */
  function overHeadroomWorkspace() {
    getAppAccessMock.mockResolvedValueOnce({ entitledPlan: 'pro' });
    poolRows([knowledgeRow('u1', 30), knowledgeRow('u2', 25)], {
      memberIds: ['u1', 'u2'],
      orgId: 'org-7',
    });
  }

  it('saves all 30 pre-existing entries even though only 25 of the pool are left', async () => {
    overHeadroomWorkspace();
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(30));
    vi.mocked(redirect).mockClear();
    await saveAgentProfileAction('es-AR', fd);
    expect(persistedKnowledge()).toHaveLength(30);
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('saved=1'));
    expect(redirect).not.toHaveBeenCalledWith(
      expect.stringContaining('error=knowledge_too_many'),
    );
  });

  it('lets an over-headroom member edit and shrink what they have', async () => {
    overHeadroomWorkspace();
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(29, 'reworded fact'));
    await saveAgentProfileAction('es-AR', fd);
    expect(persistedKnowledge()).toHaveLength(29);
  });

  it('does not abort the rest of the form for an over-headroom member', async () => {
    overHeadroomWorkspace();
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(30));
    fd.set('aiName', 'Sofia');
    fd.set('palettePrimary', '#123456');
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      'u1',
      expect.objectContaining({
        aiName: 'Sofia',
        palette: expect.objectContaining({ primary: '#123456' }),
      }),
    );
  });

  it('still refuses growth past what the member already had', async () => {
    overHeadroomWorkspace();
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(31));
    vi.mocked(redirect).mockClear();
    const refused = await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'knowledge_too_many' });
  });

  it('keeps an over-cap user able to save the entries they already had', async () => {
    poolRows([knowledgeRow('u1', 55)]);
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(55));
    vi.mocked(redirect).mockClear();
    await saveAgentProfileAction('es-AR', fd);
    expect(persistedKnowledge()).toHaveLength(55);
    expect(redirect).toHaveBeenCalledWith(expect.stringContaining('saved=1'));
  });

  it('still blocks an over-cap user from adding a new entry', async () => {
    poolRows([knowledgeRow('u1', 55)]);
    const fd = baseForm();
    fd.set('agentKnowledge', knowledgeLines(56));
    vi.mocked(redirect).mockClear();
    const refused = await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'knowledge_too_many' });
  });
});

describe('saveAgentProfileAction — viewer read-only guard', () => {
  it('bounces a read-only viewer to error=viewer_read_only without persisting', async () => {
    assertNotViewerMock.mockRejectedValueOnce(new ViewerReadOnlyError());
    vi.mocked(redirect).mockClear();
    vi.mocked(upsertAgentProfile).mockClear();

    const refused = await saveAgentProfileAction('en', baseForm());

    expect(upsertAgentProfile).not.toHaveBeenCalled();
    expect(refused).toEqual({ error: 'viewer_read_only' });
  });
});

describe('saveAgentProfileAction — autonomyLevel (draft-to-approve)', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('persists autonomyLevel=suggest from the AI tab', async () => {
    const fd = baseForm();
    fd.set('autonomyLevel', 'suggest');
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ autonomyLevel: 'suggest' }),
    );
  });

  it('falls back to auto when autonomyLevel is absent or unknown', async () => {
    const fd = baseForm();
    fd.set('autonomyLevel', 'bogus');
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ autonomyLevel: 'auto' }),
    );
  });
});

describe('saveAgentProfileAction — AI name and tone', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('persists a trimmed AI name and a known tone', async () => {
    const fd = baseForm();
    fd.set('aiName', '  Sofia  ');
    fd.set('aiTone', 'direct');
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ aiName: 'Sofia', aiTone: 'direct' }),
    );
  });

  it('nulls an empty AI name and degrades an unknown tone', async () => {
    const fd = baseForm();
    fd.set('aiName', '   ');
    fd.set('aiTone', 'sassy');
    await saveAgentProfileAction('es-AR', fd);
    expect(upsertAgentProfile).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ aiName: null, aiTone: null }),
    );
  });
});

describe('saveAgentProfileAction — qualification questions', () => {
  beforeEach(() => vi.mocked(upsertAgentProfile).mockClear());

  it('persists qualification question overrides from the AI tab', async () => {
    const fd = baseForm();
    fd.set('market', 'AR');
    // Unchecked boxes post nothing; only enabled keys arrive.
    fd.append('qualificationEnabled', 'barrio');
    fd.append('qualificationEnabled', 'presupuesto');
    fd.set('qualificationLabel:barrio', 'En qué barrio buscás?');
    fd.set('qualificationLabel:ambientes', '¿Cuántos ambientes necesitan?');
    await saveAgentProfileAction('es-AR', fd);
    const call = (upsertAgentProfile as unknown as { mock: { calls: unknown[][] } }).mock.calls.at(-1)!;
    const payload = call[1] as { qualificationQuestions: Array<{ key: string; enabled: boolean; label: string }> };
    const barrio = payload.qualificationQuestions.find((x) => x.key === 'barrio')!;
    expect(barrio.enabled).toBe(true);
    expect(barrio.label).toBe('En qué barrio buscás?');
    expect(payload.qualificationQuestions.find((x) => x.key === 'ambientes')!.enabled).toBe(false);
  });
});
