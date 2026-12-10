import { beforeEach, describe, expect, it, vi } from 'vitest';

// Viewer read-only guard on the lead-mutation server actions. A read-only team
// member (org_members.role='viewer') must not edit or delete org leads. The
// guard throws ViewerReadOnlyError before any DB write. Everything is mocked so
// this runs without Postgres.

const ensureUserMock = vi.hoisted(() => vi.fn());
const assertNotViewerMock = vi.hoisted(() => vi.fn());
const deleteLeadMock = vi.hoisted(() => vi.fn());
const ViewerReadOnlyError = vi.hoisted(
  () =>
    class ViewerReadOnlyError extends Error {
      constructor(message = 'viewer role is read-only') {
        super(message);
        this.name = 'ViewerReadOnlyError';
      }
    },
);

// db throws on any access → proves the guard short-circuits before touching it.
const dbThrows = vi.hoisted(() =>
  new Proxy(
    {},
    {
      get() {
        throw new Error('db must not be touched for a viewer');
      },
    },
  ),
);

vi.mock('@/lib/ensure-user', () => ({ ensureUser: ensureUserMock }));
vi.mock('@/lib/org-context', () => ({
  assertNotViewer: assertNotViewerMock,
  ViewerReadOnlyError,
}));
vi.mock('@/lib/leads', () => ({ deleteLead: deleteLeadMock }));
vi.mock('@reeltor/db', () => ({ db: dbThrows, leads: {} }));
vi.mock('@reeltor/listings', () => ({ rankListingsForLead: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

import {
  deleteLeadAction,
  updateLeadAgentNotesAction,
  updateLeadStateAction,
  updateLeadPreferencesAction,
} from './_actions';

function form(entries: Record<string, string>): FormData {
  const fd = new FormData();
  for (const [k, v] of Object.entries(entries)) fd.set(k, v);
  return fd;
}

describe('lead actions — viewer read-only guard', () => {
  beforeEach(() => {
    ensureUserMock.mockReset();
    ensureUserMock.mockResolvedValue({ id: 'u1' });
    assertNotViewerMock.mockReset();
    deleteLeadMock.mockReset();
  });

  it('updateLeadAgentNotesAction throws for a viewer without touching the db', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError());
    await expect(
      updateLeadAgentNotesAction('en', 'lead1', form({ agentNotes: 'hi' })),
    ).rejects.toThrow('viewer role is read-only');
  });

  it('updateLeadStateAction throws for a viewer', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError());
    await expect(
      updateLeadStateAction('en', 'lead1', form({ state: 'qualified' })),
    ).rejects.toThrow('viewer role is read-only');
  });

  it('updateLeadPreferencesAction throws for a viewer', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError());
    await expect(
      updateLeadPreferencesAction('en', 'lead1', 'beds', form({ value: '2' })),
    ).rejects.toThrow('viewer role is read-only');
  });

  it('deleteLeadAction throws for a viewer and never calls deleteLead', async () => {
    assertNotViewerMock.mockRejectedValue(new ViewerReadOnlyError());
    await expect(deleteLeadAction('en', 'lead1')).rejects.toThrow(
      'viewer role is read-only',
    );
    expect(deleteLeadMock).not.toHaveBeenCalled();
  });

  it('a non-viewer advances past the guard (deleteLead is reached)', async () => {
    assertNotViewerMock.mockResolvedValue({ user: { id: 'u1' }, org: null });
    deleteLeadMock.mockResolvedValue(undefined);
    // redirect is mocked as a no-op, so the action returns normally; the key
    // signal is that deleteLead WAS called (we got past the 403 short-circuit).
    await deleteLeadAction('en', 'lead1');
    expect(deleteLeadMock).toHaveBeenCalledWith('u1', 'lead1');
  });
});
