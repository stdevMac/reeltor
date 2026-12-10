import { describe, expect, it } from 'vitest';
import { reconcileDurableJobScope } from '../src/durable-job-scope.js';

describe('reconcileDurableJobScope', () => {
  it('canonicalizes only a Personal root migrated into a Team owned by that same user', () => {
    const row = { userId: 'owner', orgId: 'team' };
    const personalJob = { userId: 'owner', orgId: null };

    expect(reconcileDurableJobScope(row, personalJob, 'owner')).toEqual({
      userId: 'owner',
      orgId: 'team',
    });
    expect(
      reconcileDurableJobScope(row, personalJob, 'another-user'),
    ).toBeNull();
    expect(
      reconcileDurableJobScope(
        row,
        { userId: 'owner', orgId: 'another-team' },
        'owner',
      ),
    ).toBeNull();
  });
});
