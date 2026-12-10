// @vitest-environment happy-dom
//
// Decorative skyline backdrop on the dashboard home (spec
// docs/superpowers/specs/2026-06-10-dashboard-skyline-backdrop-design.md).
// It must be invisible to assistive tech, never intercept clicks, and only
// exist at lg+. Dense work surfaces (inbox, listings) must stay clean; the
// shared layout may only use it in the minimal onboarding/admin shell branch.
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { SkylineBackdrop } from '../src/app/[locale]/app/_components/skyline-backdrop';

const here = path.dirname(fileURLToPath(import.meta.url));
const readSource = (rel: string) =>
  readFileSync(path.resolve(here, rel), 'utf8');

describe('SkylineBackdrop', () => {
  afterEach(cleanup);

  it('renders a decorative, non-interactive, desktop-only fixed SVG', () => {
    const { container } = render(<SkylineBackdrop />);
    const svg = container.querySelector('svg');
    expect(svg).not.toBeNull();
    expect(svg!.getAttribute('aria-hidden')).toBe('true');
    const cls = svg!.getAttribute('class') ?? '';
    expect(cls).toContain('pointer-events-none');
    expect(cls).toContain('fixed');
    expect(cls).toContain('bottom-0');
    expect(cls).toContain('right-0');
    expect(cls).toContain('hidden');
    expect(cls).toContain('lg:block');
  });
});

describe('SkylineBackdrop scoping', () => {
  it('is rendered by both return branches of the dashboard home page', () => {
    const page = readSource('../src/app/[locale]/app/page.tsx');
    // 1 import + 2 JSX usages (empty-state branch and populated branch).
    const occurrences = page.match(/SkylineBackdrop/g) ?? [];
    expect(occurrences.length).toBeGreaterThanOrEqual(3);
  });

  it('is scoped to the minimal shared app layout branch', () => {
    const layout = readSource('../src/app/[locale]/app/layout.tsx');
    const occurrences = layout.match(/SkylineBackdrop/g) ?? [];
    // 1 import + 1 JSX usage in the onboarding/admin branch.
    expect(occurrences.length).toBe(2);
    expect(layout).toContain('if (isOnboarding || isAdminRoute)');
  });
});
