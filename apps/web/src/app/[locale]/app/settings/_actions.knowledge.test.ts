// Module mocks required for loading the settings helpers in the vitest node
// environment (next-auth → next/server is not available outside the Next.js
// bundler, and @reeltor/db builds a postgres client at import time). The tests
// themselves are pure: no DB, no real services.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const dbWhereMock = vi.hoisted(() => vi.fn().mockResolvedValue([]));
const resolveMemberUserIdsMock = vi.hoisted(() =>
  vi.fn().mockResolvedValue(['u1']),
);
// --- settleAgentKnowledge's transaction ------------------------------------
// A fake tx that records what the settlement does inside it: the two advisory
// locks, the recount selects (member ids, then their agent_profile rows) and
// the single knowledge write.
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
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('@reeltor/listings', () => ({
  upsertAgentProfile: vi.fn().mockResolvedValue({ id: 'p1' }),
  AgentProfileSlugTakenError: class extends Error {},
  ALLOWED_TIMEZONES: ['UTC'],
}));
const inArrayMock = vi.hoisted(() =>
  vi.fn((_column: unknown, _values: readonly string[]) => 'MOCK_IN_ARRAY'),
);
vi.mock('drizzle-orm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('drizzle-orm')>();
  return { ...actual, inArray: inArrayMock };
});
vi.mock('@reeltor/db', () => ({
  resolveMemberUserIds: resolveMemberUserIdsMock,
  resolveWorkspaceScope: resolveWorkspaceScopeMock,
  lockWorkspaceTransition: lockWorkspaceTransitionMock,
  agentProfile: { userId: 'user_id', agentKnowledge: 'agent_knowledge' },
  orgMembers: { userId: 'user_id', orgId: 'org_id', status: 'status' },
  db: {
    select: () => ({ from: () => ({ where: dbWhereMock }) }),
    transaction: dbTransactionMock,
  },
}));

import {
  knowledgeAllowanceFrom,
  parseAgentKnowledgeForm,
  resolveKnowledgeAllowance,
  settleAgentKnowledge,
  KnowledgeTooManyError,
  KNOWLEDGE_CAP_LOCK_NAMESPACE,
} from './_knowledge';

function fd(value: string): FormData {
  const f = new FormData();
  f.set('agentKnowledge', value);
  return f;
}

describe('parseAgentKnowledgeForm', () => {
  it('splits non-empty trimmed lines into entries', () => {
    const out = parseAgentKnowledgeForm(
      fd('Acepto mascotas en PH\n  Cochera opcional +$50  \n\nExpensas ~$80k'),
      10,
    );
    expect(out).toEqual([
      'Acepto mascotas en PH',
      'Cochera opcional +$50',
      'Expensas ~$80k',
    ]);
  });

  it('returns [] for blank / whitespace-only input', () => {
    expect(parseAgentKnowledgeForm(fd('   \n  \n'), 10)).toEqual([]);
    expect(parseAgentKnowledgeForm(new FormData(), 10)).toEqual([]);
  });

  it('dedupes case-insensitively, keeping first spelling', () => {
    expect(parseAgentKnowledgeForm(fd('Pet friendly\npet friendly'), 10)).toEqual([
      'Pet friendly',
    ]);
  });

  it('caps each entry to 280 chars', () => {
    const long = 'a'.repeat(400);
    expect(parseAgentKnowledgeForm(fd(long), 10)[0]).toHaveLength(280);
  });

  it('throws KnowledgeTooManyError when entry count exceeds the cap', () => {
    const eleven = Array.from({ length: 11 }, (_, i) => `fact ${i}`).join('\n');
    expect(() => parseAgentKnowledgeForm(fd(eleven), 10)).toThrow(
      KnowledgeTooManyError,
    );
    // exactly at the cap is allowed
    const ten = Array.from({ length: 10 }, (_, i) => `fact ${i}`).join('\n');
    expect(parseAgentKnowledgeForm(fd(ten), 10)).toHaveLength(10);
  });
});

describe('knowledgeAllowanceFrom', () => {
  it('gives a solo member the whole plan cap', () => {
    const a = knowledgeAllowanceFrom({
      workspaceCap: 10,
      othersUsed: 0,
      ownUsed: 3,
      shared: false,
    });
    expect(a.headroom).toBe(10);
    expect(a.maxEntries).toBe(10);
  });

  it("subtracts teammates' usage from the shared pool", () => {
    const a = knowledgeAllowanceFrom({
      workspaceCap: 50,
      othersUsed: 45,
      ownUsed: 2,
      shared: true,
    });
    expect(a.headroom).toBe(5);
    expect(a.maxEntries).toBe(5);
  });

  it('floors the max at what the member already saved (no-growth, never lockout)', () => {
    // Teammates took 25 of a 50 pool AFTER this member saved 30 rows.
    const a = knowledgeAllowanceFrom({
      workspaceCap: 50,
      othersUsed: 25,
      ownUsed: 30,
      shared: true,
    });
    expect(a.headroom).toBe(25);
    // Re-posting the existing 30 must pass; a 31st must not.
    expect(a.maxEntries).toBe(30);
  });

  it('floors at the saved count after a plan downgrade too', () => {
    const a = knowledgeAllowanceFrom({
      workspaceCap: 10,
      othersUsed: 0,
      ownUsed: 25,
      shared: false,
    });
    expect(a.maxEntries).toBe(25);
  });

  it('never returns negative headroom when the pool is already overdrawn', () => {
    const a = knowledgeAllowanceFrom({
      workspaceCap: 10,
      othersUsed: 40,
      ownUsed: 0,
      shared: true,
    });
    expect(a.headroom).toBe(0);
    expect(a.maxEntries).toBe(0);
  });
});

describe('resolveKnowledgeAllowance', () => {
  it('splits the member set into own vs teammate usage', async () => {
    resolveMemberUserIdsMock.mockResolvedValueOnce(['u1', 'u2', 'u3']);
    dbWhereMock.mockResolvedValueOnce([
      { userId: 'u1', agentKnowledge: ['a', 'b', 'c'] },
      { userId: 'u2', agentKnowledge: ['d'] },
      { userId: 'u3', agentKnowledge: null },
    ]);
    const a = await resolveKnowledgeAllowance('u1', 50);
    expect(a.ownUsed).toBe(3);
    expect(a.othersUsed).toBe(1);
    expect(a.headroom).toBe(49);
    expect(a.maxEntries).toBe(49);
    expect(a.shared).toBe(true);
  });

  it('marks a solo actor as unshared and reads only their own row', async () => {
    resolveMemberUserIdsMock.mockResolvedValueOnce(['u1']);
    dbWhereMock.mockResolvedValueOnce([
      { userId: 'u1', agentKnowledge: ['a', 'b'] },
    ]);
    const a = await resolveKnowledgeAllowance('u1', 10);
    expect(a.shared).toBe(false);
    expect(a.othersUsed).toBe(0);
    expect(a.ownUsed).toBe(2);
    expect(a.maxEntries).toBe(10);
  });
});

// The authoritative half of the cap. resolveKnowledgeAllowance above reads a
// pre-write snapshot, so two teammates saving at once both see the same
// headroom; only a count taken INSIDE the locked transaction can decide.
describe('settleAgentKnowledge — the pool gate that actually decides', () => {
  /** The values drizzle bound into a `sql` statement. They sit in queryChunks
   *  either raw or wrapped in a Param; the literal text between them is a
   *  StringChunk whose `value` is a string[], so both shapes are skipped. */
  function sqlParams(statement: unknown): unknown[] {
    const chunks = (statement as { queryChunks?: unknown[] }).queryChunks ?? [];
    const bound: unknown[] = [];
    for (const chunk of chunks) {
      if (typeof chunk === 'string' || typeof chunk === 'number') {
        bound.push(chunk);
        continue;
      }
      const inner = (chunk as { value?: unknown } | null)?.value;
      if (typeof inner === 'string' || typeof inner === 'number') {
        bound.push(inner);
      }
    }
    return bound;
  }
  /** The entries the settlement persisted, or null when it never wrote. */
  function written(): string[] | null {
    const call = txUpdateSetMock.mock.calls.at(-1);
    return call
      ? (call[0] as { agentKnowledge: string[] }).agentKnowledge
      : null;
  }
  /** Queue the in-transaction recount: a Team resolves its ACTIVE member ids
   *  first, then reads those members' rows; Personal reads only its own row. */
  function inTransaction(
    rows: Array<{ userId: string; agentKnowledge: string[] | null }>,
    org?: { orgId: string; memberIds: string[] },
  ) {
    if (org) {
      resolveWorkspaceScopeMock.mockResolvedValueOnce({
        kind: 'organization',
        orgId: org.orgId,
        actorUserId: 'u1',
        role: 'manager',
      });
      txSelectWhereMock.mockResolvedValueOnce(
        org.memberIds.map((userId) => ({ userId })),
      );
    }
    txSelectWhereMock.mockResolvedValueOnce(rows);
  }
  function entries(count: number, prefix = 'fact'): string[] {
    return Array.from({ length: count }, (_, i) => `${prefix} ${i}`);
  }

  beforeEach(() => {
    lockWorkspaceTransitionMock.mockClear();
    resolveWorkspaceScopeMock.mockReset();
    resolveWorkspaceScopeMock.mockResolvedValue({
      kind: 'personal',
      userId: 'u1',
    });
    txExecuteMock.mockClear();
    txSelectWhereMock.mockReset();
    txSelectWhereMock.mockResolvedValue([]);
    txUpdateSetMock.mockClear();
    txUpdateWhereMock.mockClear();
    dbTransactionMock.mockClear();
    inArrayMock.mockClear();
  });

  it('persists the entries when the in-transaction count leaves room', async () => {
    inTransaction([{ userId: 'u1', agentKnowledge: ['old'] }]);
    const allowance = await settleAgentKnowledge({
      userId: 'u1',
      workspaceCap: 10,
      entries: ['a', 'b'],
    });
    expect(dbTransactionMock).toHaveBeenCalledTimes(1);
    expect(written()).toEqual(['a', 'b']);
    expect(allowance.maxEntries).toBe(10);
  });

  it('takes the workspace-transition lock and then the KCAP pool lock, before counting', async () => {
    inTransaction([]);
    await settleAgentKnowledge({
      userId: 'u1',
      workspaceCap: 10,
      entries: ['a'],
    });
    expect(lockWorkspaceTransitionMock).toHaveBeenCalledWith(
      expect.anything(),
      'u1',
    );
    expect(txExecuteMock).toHaveBeenCalledTimes(1);
    // Personal: the pool belongs to the user, so the lock is keyed on them.
    expect(sqlParams(txExecuteMock.mock.calls[0]?.[0])).toEqual(
      expect.arrayContaining([KNOWLEDGE_CAP_LOCK_NAMESPACE, 'u1']),
    );
    // Both locks precede the count and the write — a lock taken afterwards
    // would serialize nothing.
    const lockOrder = lockWorkspaceTransitionMock.mock.invocationCallOrder[0]!;
    const poolLockOrder = txExecuteMock.mock.invocationCallOrder[0]!;
    expect(lockOrder).toBeLessThan(poolLockOrder);
    expect(poolLockOrder).toBeLessThan(
      txSelectWhereMock.mock.invocationCallOrder[0]!,
    );
    expect(poolLockOrder).toBeLessThan(
      txUpdateSetMock.mock.invocationCallOrder[0]!,
    );
  });

  it('keys the pool lock on the ORG so every seat of a Team serializes', async () => {
    inTransaction([{ userId: 'u2', agentKnowledge: ['x'] }], {
      orgId: 'org-7',
      memberIds: ['u1', 'u2'],
    });
    await settleAgentKnowledge({
      userId: 'u1',
      workspaceCap: 50,
      entries: ['a'],
    });
    expect(sqlParams(txExecuteMock.mock.calls[0]?.[0])).toEqual(
      expect.arrayContaining([KNOWLEDGE_CAP_LOCK_NAMESPACE, 'org-7']),
    );
    // …and the recount spans every ACTIVE member, not just the actor.
    expect(inArrayMock.mock.calls.at(-1)?.[1]).toEqual(['u1', 'u2']);
    expect(written()).toEqual(['a']);
  });

  it('counts the actor even when their profile row is missing from the org query', async () => {
    inTransaction([], { orgId: 'org-7', memberIds: ['u2'] });
    await settleAgentKnowledge({
      userId: 'u1',
      workspaceCap: 50,
      entries: ['a'],
    });
    expect(inArrayMock.mock.calls.at(-1)?.[1]).toEqual(['u2', 'u1']);
  });

  it('refuses entries that no longer fit the pool when recounted in-transaction', async () => {
    // The teammate committed 45 of the 50-entry pool after the page's snapshot.
    inTransaction([{ userId: 'u2', agentKnowledge: entries(45, 'u2 fact') }], {
      orgId: 'org-7',
      memberIds: ['u1', 'u2'],
    });
    await expect(
      settleAgentKnowledge({
        userId: 'u1',
        workspaceCap: 50,
        entries: entries(6),
      }),
    ).rejects.toBeInstanceOf(KnowledgeTooManyError);
    expect(txUpdateSetMock).not.toHaveBeenCalled();
  });

  it('re-applies the no-growth floor against the in-transaction own count', async () => {
    // 30 already saved by this member, 25 by a teammate: the 50-pool is over
    // drawn, but re-posting the existing 30 must still go through.
    inTransaction(
      [
        { userId: 'u1', agentKnowledge: entries(30) },
        { userId: 'u2', agentKnowledge: entries(25, 'u2 fact') },
      ],
      { orgId: 'org-7', memberIds: ['u1', 'u2'] },
    );
    const allowance = await settleAgentKnowledge({
      userId: 'u1',
      workspaceCap: 50,
      entries: entries(30),
    });
    expect(allowance.headroom).toBe(25);
    expect(allowance.maxEntries).toBe(30);
    expect(written()).toHaveLength(30);
  });

  it('still refuses growth past the in-transaction floor', async () => {
    inTransaction(
      [
        { userId: 'u1', agentKnowledge: entries(30) },
        { userId: 'u2', agentKnowledge: entries(25, 'u2 fact') },
      ],
      { orgId: 'org-7', memberIds: ['u1', 'u2'] },
    );
    await expect(
      settleAgentKnowledge({
        userId: 'u1',
        workspaceCap: 50,
        entries: entries(31),
      }),
    ).rejects.toBeInstanceOf(KnowledgeTooManyError);
    expect(txUpdateSetMock).not.toHaveBeenCalled();
  });

  it('clears the column when the member posts an empty list', async () => {
    inTransaction([{ userId: 'u1', agentKnowledge: entries(3) }]);
    await settleAgentKnowledge({
      userId: 'u1',
      workspaceCap: 10,
      entries: [],
    });
    expect(written()).toEqual([]);
  });
});
