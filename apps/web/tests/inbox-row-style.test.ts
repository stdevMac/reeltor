import { describe, expect, it } from 'vitest';
import { inboxRowStyle } from '../src/lib/inbox-row-style';

describe('inboxRowStyle', () => {
  it('leaves a read row visually unchanged', () => {
    const s = inboxRowStyle(false);
    expect(s.name).toContain('text-neutral-100');
    expect(s.preview).toContain('text-neutral-400');
    expect(s.showMarker).toBe(false);
  });

  it('brightens an unread row and shows the marker', () => {
    const s = inboxRowStyle(true);
    expect(s.name).toContain('text-neutral-50');
    expect(s.name).toContain('font-medium');
    expect(s.preview).toContain('text-neutral-200');
    expect(s.showMarker).toBe(true);
  });

  it('stays on the sand palette, never an AI glow', () => {
    const all = Object.values(inboxRowStyle(true)).join(' ');
    expect(all).not.toMatch(/purple|indigo|violet|blue|shadow-\[0_0/);
  });
});
