import { describe, it, expect } from 'vitest';
import {
  CLOSING_TEMPLATES,
  DEFAULT_CLOSING_TEMPLATE,
  ASPECT_DIMENSIONS,
  TEMPLATE_STYLES,
  isClosingTemplate,
} from '../src/closing-templates';

describe('closing-templates registry', () => {
  it('ships at least 3 templates including the default', () => {
    expect(CLOSING_TEMPLATES.length).toBeGreaterThanOrEqual(3);
    expect(CLOSING_TEMPLATES).toContain(DEFAULT_CLOSING_TEMPLATE);
  });

  it('every template has a fully-opaque style (no rgba alpha background)', () => {
    for (const t of CLOSING_TEMPLATES) {
      const style = TEMPLATE_STYLES[t];
      expect(style).toBeDefined();
      expect(style.background).not.toMatch(/rgba\([^)]*,\s*0?\.\d+\s*\)/);
    }
  });

  it('defines native canvas dimensions per aspect', () => {
    expect(ASPECT_DIMENSIONS['16:9']).toEqual({ width: 1920, height: 1080 });
    expect(ASPECT_DIMENSIONS['9:16']).toEqual({ width: 1080, height: 1920 });
    expect(ASPECT_DIMENSIONS['1:1']).toEqual({ width: 1080, height: 1080 });
  });

  it('validates template ids', () => {
    expect(isClosingTemplate(DEFAULT_CLOSING_TEMPLATE)).toBe(true);
    expect(isClosingTemplate('nope')).toBe(false);
  });
});
