import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

describe('availability timezone setup', () => {
  it('keeps selection and saving inline without a Settings detour', () => {
    const pageSource = readFileSync(
      new URL('../src/app/[locale]/app/availability/page.tsx', import.meta.url),
      'utf8',
    );
    const formSource = readFileSync(
      new URL(
        '../src/app/[locale]/app/availability/_components/timezone-form.tsx',
        import.meta.url,
      ),
      'utf8',
    );

    expect(pageSource).toContain('timezones={ALLOWED_TIMEZONES}');
    expect(pageSource).toContain('timezoneLabelTimestamp={timezoneLabelTimestamp}');
    expect(formSource).toContain('id="availability-timezone"');
    expect(formSource).toContain('saveTimezoneAction');
    expect(pageSource).not.toContain('/app/settings');
    expect(formSource).not.toContain('settingsHref');
  });
});
