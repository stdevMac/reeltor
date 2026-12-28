import { beforeEach, describe, expect, it, vi } from 'vitest';

const reassignLead = vi.hoisted(() =>
  vi.fn(async () => {}),
);
const createNotification = vi.hoisted(() => vi.fn(async () => {}));
const recordLeadEvent = vi.hoisted(() => vi.fn(async () => {}));
const resolveWorkspaceScope = vi.hoisted(() => vi.fn());
const ensureUser = vi.hoisted(() => vi.fn());
const assertNotViewer = vi.hoisted(() => vi.fn(async () => {}));
const revalidatePath = vi.hoisted(() => vi.fn());
const redirect = vi.hoisted(() =>
  vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
);

vi.mock('next/cache', () => ({ revalidatePath }));
vi.mock('next/navigation', () => ({ redirect }));
vi.mock('@/lib/ensure-user', () => ({ ensureUser }));
vi.mock('@/lib/org-context', () => ({ assertNotViewer }));
vi.mock('@reeltor/db', async () => {
  const actual = await vi.importActual<Record<string, unknown>>('@reeltor/db');
  return {
    ...actual,
    createNotification,
    reassignLead,
    recordLeadEvent,
    resolveWorkspaceScope,
  };
});
// rankListingsForLead is imported by other actions in the same module.
vi.mock('@reeltor/listings', () => ({
  rankListingsForLead: vi.fn(async () => []),
}));

describe('assignLeadAction', () => {
  beforeEach(() => {
    reassignLead.mockClear();
    recordLeadEvent.mockClear();
    resolveWorkspaceScope.mockReset();
    ensureUser.mockReset();
    assertNotViewer.mockClear();
    revalidatePath.mockClear();
    redirect.mockClear();
  });

  it('refuses when the actor is not a manager or owner', async () => {
    ensureUser.mockResolvedValue({ id: 'agent-1' });
    resolveWorkspaceScope.mockResolvedValue({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'agent-1',
      role: 'agent',
    });
    const { assignLeadAction } = await import(
      '../src/app/[locale]/app/leads/_actions'
    );
    const fd = new FormData();
    fd.set('toUserId', '00000000-0000-0000-0000-000000000002');
    await expect(assignLeadAction('en', 'lead-1', fd)).rejects.toThrow(
      'forbidden',
    );
    expect(reassignLead).not.toHaveBeenCalled();
  });

  it('delegates to reassignLead for a manager', async () => {
    ensureUser.mockResolvedValue({ id: 'mgr-1' });
    resolveWorkspaceScope.mockResolvedValue({
      kind: 'organization',
      orgId: 'org-1',
      actorUserId: 'mgr-1',
      role: 'manager',
    });
    const { assignLeadAction } = await import(
      '../src/app/[locale]/app/leads/_actions'
    );
    const fd = new FormData();
    fd.set('toUserId', '00000000-0000-0000-0000-000000000002');
    await assignLeadAction('en', 'lead-1', fd);
    expect(reassignLead).toHaveBeenCalledWith({
      orgId: 'org-1',
      leadId: 'lead-1',
      toUserId: '00000000-0000-0000-0000-000000000002',
    });
    expect(recordLeadEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        leadId: 'lead-1',
        kind: 'assignment',
        actorUserId: 'mgr-1',
      }),
    );
    expect(createNotification).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'lead_assigned', userId: '00000000-0000-0000-0000-000000000002', data: { leadId: 'lead-1' } }),
    );
  });
});
