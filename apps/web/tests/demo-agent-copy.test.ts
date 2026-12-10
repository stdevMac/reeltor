import { describe, expect, it } from 'vitest';
import { buildDemoAgentCopy } from '../src/lib/demo-agent-copy';

describe('buildDemoAgentCopy', () => {
  it('maps demo namespace translations to agent profile fields', () => {
    const copy = buildDemoAgentCopy((key) => `[demo.${key}]`);

    expect(copy).toEqual({
      bio: '[demo.profileBio]',
      specialty: '[demo.profileSpecialty]',
      businessHours: '[demo.businessHours]',
    });
  });
});
