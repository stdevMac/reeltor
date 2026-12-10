import { describe, it, expect } from 'vitest';
import { touchupRefId } from '@/lib/touchup-ref-id';

describe('touchupRefId', () => {
  const photo = '11111111-1111-1111-1111-111111111111';

  it('is stable for identical (photo, preset, prompt) — a retry dedups (charged once)', () => {
    expect(touchupRefId(photo, 'declutter')).toBe(touchupRefId(photo, 'declutter'));
    expect(touchupRefId(photo, 'declutter', 'brighten it')).toBe(
      touchupRefId(photo, 'declutter', 'brighten it'),
    );
  });

  it('differs by preset — a distinct enhancement of the same photo is charged separately', () => {
    expect(touchupRefId(photo, 'declutter')).not.toBe(touchupRefId(photo, 'sky_replace'));
  });

  it('differs by customPrompt — distinct prompts are distinct operations', () => {
    expect(touchupRefId(photo, 'declutter', 'add plants')).not.toBe(
      touchupRefId(photo, 'declutter', 'remove cables'),
    );
    // preset-only vs custom-prompt are also distinct
    expect(touchupRefId(photo, 'declutter')).not.toBe(
      touchupRefId(photo, 'declutter', 'anything'),
    );
  });

  it('differs by photo — never collides across photos', () => {
    const other = '22222222-2222-2222-2222-222222222222';
    expect(touchupRefId(photo, 'declutter')).not.toBe(touchupRefId(other, 'declutter'));
  });

  it('is namespaced to touchups (no collision with bare-uuid spend refs)', () => {
    expect(touchupRefId(photo, 'declutter')).toMatch(/^touchup:/);
  });
});
