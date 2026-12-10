import { describe, expect, it } from 'vitest';
import { resolveReengageTemplateConfigured } from './reengage-template-config';

describe('resolveReengageTemplateConfigured', () => {
  it('is false when unset or blank', () => {
    expect(resolveReengageTemplateConfigured({} as NodeJS.ProcessEnv)).toBe(false);
    expect(
      resolveReengageTemplateConfigured({
        KAPSO_REENGAGE_TEMPLATE_NAME: '  ',
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(false);
  });

  it('is true when name is set', () => {
    expect(
      resolveReengageTemplateConfigured({
        KAPSO_REENGAGE_TEMPLATE_NAME: 'buyer_reengage',
      } as unknown as NodeJS.ProcessEnv),
    ).toBe(true);
  });
});
