import { describe, expect, it } from 'vitest';
import { db } from './client';
import {
  peekWorkspaceScopeMemo,
  resolveWorkspaceScope,
  runWithWorkspaceScopeMemo,
  seedWorkspaceScopeMemo,
  type WorkspaceScopeExecutor,
} from './workspace-scope';

describe('runWithWorkspaceScopeMemo', () => {
  it('reuses a seeded default-db scope for the same user', async () => {
    const scope = { kind: 'personal' as const, userId: 'user-1' };
    await runWithWorkspaceScopeMemo(async () => {
      seedWorkspaceScopeMemo('user-1', scope);
      await expect(resolveWorkspaceScope('user-1')).resolves.toBe(scope);
      await expect(resolveWorkspaceScope('user-1', db)).resolves.toBe(scope);
    });
  });

  it('does not leak the memo after the run ends', async () => {
    const scope = { kind: 'personal' as const, userId: 'user-1' };
    await runWithWorkspaceScopeMemo(async () => {
      seedWorkspaceScopeMemo('user-1', scope);
      expect(peekWorkspaceScopeMemo('user-1')).toBe(scope);
    });
    expect(peekWorkspaceScopeMemo('user-1')).toBeUndefined();
    expect(() => seedWorkspaceScopeMemo('user-1', scope)).toThrow(
      /outside runWithWorkspaceScopeMemo/,
    );
  });

  it('does not use the memo for a transaction executor', async () => {
    const scope = { kind: 'personal' as const, userId: 'user-1' };
    const tx = {
      select: () => {
        throw new Error('tx lookup should run');
      },
    } as unknown as WorkspaceScopeExecutor;

    await runWithWorkspaceScopeMemo(async () => {
      seedWorkspaceScopeMemo('user-1', scope);
      await expect(resolveWorkspaceScope('user-1', tx)).rejects.toThrow(
        'tx lookup should run',
      );
    });
  });

  it('does not reuse a memo seeded for a different user', async () => {
    const scope = { kind: 'personal' as const, userId: 'user-1' };
    await runWithWorkspaceScopeMemo(async () => {
      seedWorkspaceScopeMemo('user-1', scope);
      expect(peekWorkspaceScopeMemo('user-2')).toBeUndefined();
    });
  });
});
